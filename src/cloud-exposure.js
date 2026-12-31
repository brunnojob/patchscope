// Remote administration and database ports that should not face the internet.
const sensitivePorts = new Map([
  [22, "SSH"], [3389, "RDP"], [5432, "PostgreSQL"], [3306, "MySQL"], [27017, "MongoDB"], [6379, "Redis"],
]);
const openNetwork = /^(?:0\.0\.0\.0\/0|::\/0)$/;
const rank = { high: 1, critical: 2 };

const newFrame = (header = "", parent = null) => ({ header, parent, values: new Map(), key: null, lists: 0 });

function addValue(frame, key, text, line) {
  if (!frame.values.has(key)) frame.values.set(key, []);
  frame.values.get(key).push({ text, line });
}

const collect = (frame, ...keys) => keys.flatMap((key) => frame.values.get(key) ?? []);
const firstAdded = (values) => values.find(({ line }) => line.kind === "add")?.line.new;
const portNumber = (values) => /^\d{1,5}$/.test(values[0]?.text ?? "") ? Number(values[0].text) : null;

function openIngress(frame) {
  const networks = collect(frame, "cidr_blocks", "ipv6_cidr_blocks", "cidr_ipv4", "cidr_ipv6", "CidrIp", "CidrIpv6")
    .filter(({ text }) => openNetwork.test(text));
  if (!networks.length) return null;
  const outbound = [frame.header, ...collect(frame, "type").map(({ text }) => text),
    ...(frame.parent ? [frame.parent.header, ...collect(frame.parent, "Type").map(({ text }) => text)] : [])];
  if (outbound.some((text) => /egress/i.test(text))) return null;

  const from = collect(frame, "from_port", "FromPort");
  const to = collect(frame, "to_port", "ToPort");
  const protocol = collect(frame, "protocol", "ip_protocol", "IpProtocol");
  const protocolName = protocol[0]?.text.toLowerCase();
  if (protocolName === "1" || protocolName === "58" || /^icmp/.test(protocolName ?? "")) return null;
  const line = firstAdded([...networks, ...from, ...to, ...protocol]);
  if (!line) return null;

  const low = portNumber(from) ?? portNumber(to);
  const high = portNumber(to) ?? low;
  const everyPort = protocolName === "-1" || protocolName === "all" || (low !== null && low <= 1 && high === 65535);
  const services = low === null ? [] : [...sensitivePorts].filter(([port]) => port >= low && port <= high);
  if (!everyPort && !services.length) return null;
  const exposed = everyPort ? "all ports" : services.map(([port, name]) => `${name} (${port})`).join(", ");
  return {
    severity: everyPort ? "critical" : "high",
    line,
    title: "A security group rule is open to the internet",
    reason: `The visible rule accepts traffic from any address on ${exposed}.`,
    action: "Limit the source to known networks or another security group, or use a VPN, bastion or session manager.",
  };
}

function wildcardGrant(frame) {
  // An aws_iam_policy_document statement allows by default.
  const document = frame.header === "statement" || (frame.header === "content" && frame.parent?.header === "statement");
  const effect = collect(frame, "Effect", "effect");
  if (effect.length ? effect[0].text !== "Allow" : !document) return null;
  const actions = collect(frame, "Action", "actions");
  const anyAction = actions.filter(({ text }) => text === "*" || text === "*:*");
  let anyResource = collect(frame, "Resource", "resources").filter(({ text }) => text === "*");
  // "*" is the attached resource itself in a resource policy, and most Describe
  // and List calls do not support a narrower resource.
  const resourcePolicy = frame.principal || frame.values.has("Principal");
  const listing = actions.length > 0 && actions.every(({ text }) => /^[\w-]+:(?:Describe|List)[\w*]*$/.test(text));
  if (!anyAction.length && (resourcePolicy || listing)) anyResource = [];
  if (!anyAction.length && !anyResource.length) return null;
  const line = firstAdded([...anyAction, ...anyResource, ...effect]);
  if (!line) return null;
  const both = anyAction.length > 0 && anyResource.length > 0;
  return {
    severity: both ? "critical" : "high",
    line,
    title: "An IAM policy allows a wildcard",
    reason: both ? "The visible statement allows every action on every resource."
      : anyAction.length ? "The visible statement allows every action." : "The visible statement applies its actions to every resource.",
    action: "List the specific actions and resource ARNs the workload needs.",
  };
}

// Record only complete literal assignments. Comments and heredoc examples are not settings.
function markStorageSettings(lines) {
  let blockComment = false;
  let heredoc;
  for (const line of lines) {
    if (line.restart) { blockComment = false; heredoc = undefined; }
    if (heredoc) {
      if (line.text.trim() === heredoc) heredoc = undefined;
      continue;
    }
    let code = "";
    let start = 0;
    const tokens = /"(?:\\.|[^"\\])*(?:"|$)|\/\*|\/\/|#|<<-?([\w-]+)/g;
    while (tokens.lastIndex < line.text.length) {
      if (blockComment) {
        const end = line.text.indexOf("*/", tokens.lastIndex);
        if (end < 0) break;
        blockComment = false;
        start = tokens.lastIndex = end + 2;
        continue;
      }
      const token = tokens.exec(line.text);
      if (!token) break;
      if (token[0].startsWith('"')) continue;
      code += line.text.slice(start, token.index);
      if (token[0] === "/*") { blockComment = true; code += " "; continue; }
      if (token[1]) heredoc = token[1];
      start = line.text.length;
      break;
    }
    if (!blockComment) code += line.text.slice(start);
    if (line.kind !== "add") continue;
    const assignment = /(?:^|\{)\s*(acl|encrypted|storage_encrypted|at_rest_encryption_enabled)\s*=\s*("public-read(?:-write)?"|false)\s*\}*\s*$/.exec(code);
    if (assignment) line.storageKey = assignment[1];
  }
}

function publicAcl(frame) {
  if (frame.header && !/^aws_s3_(?:bucket(?:_acl|_object)?|object)$/.test(frame.header)) return null;
  const setting = collect(frame, "acl").find(value => value.line.storageKey === "acl" && /^public-read(?:-write)?$/.test(value.text));
  if (!setting) return null;
  const acl = setting.text;
  const line = setting.line.new;
  const writable = acl === "public-read-write";
  return {
    severity: writable ? "critical" : "high",
    line,
    title: "Review a public storage ACL",
    reason: `The visible ACL requests public ${writable ? "read and write" : "read"} access.`,
    action: "Use a private ACL and block public access, or serve public files through a CDN.",
  };
}

const encryptionArguments = ["encrypted", "storage_encrypted", "at_rest_encryption_enabled"];

function unencryptedStorage(frame) {
  if (frame.header && !/^(?:aws_[\w]+|root_block_device|ebs_block_device)$/.test(frame.header)) return null;
  const line = firstAdded(encryptionArguments.flatMap(key =>
    collect(frame, key).filter(value => value.line.storageKey === key && value.text === "false")));
  if (!line) return null;
  return {
    severity: "high",
    line,
    title: "Storage encryption is turned off",
    reason: "The visible block turns off encryption at rest.",
    action: "Turn encryption on, with a customer managed key if your policy needs one. Existing storage may have to be replaced.",
  };
}

const bracedToken = /\s+|(#|\/\/)|"((?:[^"\\]|\\.|\\$)*)(?:"|$)|([\w.*-]+)|([{}[\]:=,])|./gy;

// Reads HCL and JSON, including JSON inside a heredoc or jsonencode().
function readBraced(lines, comments, close) {
  let frame = newFrame();
  for (const line of lines) {
    if (line.restart) {
      for (let open = frame; open; open = open.parent) close(open);
      frame = newFrame();
    }
    if (!frame.lists) frame.key = null;
    let words = [];
    bracedToken.lastIndex = 0;
    for (let match; bracedToken.lastIndex < line.text.length && (match = bracedToken.exec(line.text));) {
      const [, comment, quoted, bare, mark] = match;
      if (comment) {
        if (comments) break;
        continue;
      }
      const word = quoted ?? bare;
      if (word !== undefined) {
        words.push(word);
        if (frame.key) addValue(frame, frame.key, word, line);
      } else if ((mark === ":" || mark === "=") && words.length) {
        if (!frame.key || !frame.lists) frame.key = words.at(-1);
        words = [];
      } else if (mark === ",") {
        if (!frame.lists) frame.key = null;
        words = [];
      } else if (mark === "[") {
        frame.lists++;
      } else if (mark === "]") {
        frame.lists = Math.max(0, frame.lists - 1);
      } else if (mark === "{") {
        const header = (/^(?:resource|dynamic)$/.test(words[0]) ? words[1] : words[0]) ?? frame.key ?? "";
        if (header === "principals" || header === "Principal") frame.principal = true;
        frame = newFrame(header, frame);
        words = [];
      } else if (mark === "}") {
        close(frame);
        frame = frame.parent ?? newFrame();
        words = [];
      }
    }
  }
  for (let open = frame; open; open = open.parent) close(open);
}

const yamlValues = (text) => {
  const value = text.replace(/\s#.*$/, "").trim();
  const items = value.startsWith("[") ? value.replace(/^\[|\]$/g, "").split(",") : [value];
  return items.map((item) => item.trim().replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean);
};

// Reads block-style YAML. The column of each key identifies its mapping.
function readYaml(lines, close) {
  let stack = [];
  const closeFrom = (column) => {
    while (stack.length && stack.at(-1).column > column) close(stack.pop());
  };
  for (const line of lines) {
    if (line.restart) closeFrom(-1);
    let column = line.text.search(/\S/);
    if (column < 0 || line.text[column] === "#") continue;
    let rest = line.text.slice(column);
    closeFrom(column);
    for (let dash; (dash = /^-\s+(?=\S)/.exec(rest));) {
      rest = rest.slice(dash[0].length);
      column += dash[0].length;
      closeFrom(column - 1);
    }
    const pair = /^["']?([\w.:-]+?)["']?:(?:\s+(.*))?$/.exec(rest);
    const parent = stack.at(-1);
    if (!pair) {
      if (parent?.key) for (const value of yamlValues(rest)) addValue(parent, parent.key, value, line);
      continue;
    }
    let frame = parent;
    if (frame?.column !== column) {
      frame = Object.assign(newFrame(parent?.key ?? "", parent), { column });
      stack.push(frame);
    }
    frame.key = pair[1];
    if (!frame.values.has(frame.key)) frame.values.set(frame.key, []);
    for (const value of yamlValues(pair[2] ?? "")) addValue(frame, frame.key, value, line);
  }
  closeFrom(-1);
}

// Reports the most severe finding of each check in a file.
export function cloudExposure(file) {
  const terraform = /\.tf$/i.test(file.path);
  const yaml = /\.ya?ml$/i.test(file.path);
  if (!terraform && !yaml && !/\.(?:json|template)$/i.test(file.path)) return [];
  if (!file.lines.some(({ kind, text }) => kind !== "remove" && /["'\s[]\*["'\s\],]|["'\s[]\*$|\*:\*|0\.0\.0\.0\/0|::\/0/.test(text)
    || (terraform && /public-read|encrypt/.test(text)))) return [];

  let restart = false;
  const lines = [];
  for (const { kind, text, new: number } of file.lines) {
    // Separate hunks are not one block.
    if (kind === "hunk") restart = true;
    if (kind !== "add" && kind !== "context") continue;
    lines.push({ text, kind, new: number, restart });
    restart = false;
  }
  if (terraform && lines.some(line => line.kind === "add" && /public-read|encrypt/.test(line.text))) markStorageSettings(lines);
  const checks = { openIngress, wildcardGrant, ...(terraform && { publicAcl, unencryptedStorage }) };
  const found = {};
  const close = (frame) => {
    for (const [name, check] of Object.entries(checks)) {
      const finding = check(frame);
      if (finding && (!found[name] || rank[finding.severity] > rank[found[name].severity])) found[name] = finding;
    }
  };
  if (yaml || (/\.template$/i.test(file.path) && !lines.some(({ text }) => /^\s*[{}]/.test(text)))) readYaml(lines, close);
  else readBraced(lines, terraform, close);
  return Object.values(found).sort((a, b) => a.line - b.line);
}
