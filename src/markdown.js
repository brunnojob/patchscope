// These entities keep user-provided text out of Markdown syntax and GFM table
// delimiters. Render supplied paths and justifications as code so GitHub's
// post-processing also leaves mentions and URLs inert.
export function markdownText(value) {
  return String(value)
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ")
    .replace(/[!&()*:<>@[\\\]_`{|}~#]/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function markdownLiteral(value) {
  return `<code>${markdownText(value)}</code>`;
}
