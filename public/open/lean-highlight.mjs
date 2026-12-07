// Lean source as HTML. The text is escaped piece by piece, so nothing a contributor wrote reaches
// the page as markup; only the spans added here do. Used by the build and by the app.
const escapeHtml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const keywords = new Set(['theorem', 'lemma', 'def', 'abbrev', 'structure', 'inductive', 'class', 'instance', 'namespace', 'section', 'end',
  'open', 'import', 'by', 'fun', 'forall', 'exists', 'Exists', 'Type', 'Prop', 'Sort', 'where', 'let', 'have', 'show', 'from', 'in', 'match', 'with',
  'if', 'then', 'else', 'Not', 'noncomputable', 'private', 'protected', 'axiom', '∀', '∃', 'λ']);
const declares = new Set(['theorem', 'lemma', 'def', 'abbrev', 'structure', 'inductive', 'class', 'axiom']);
const token = /[A-Za-z_][A-Za-z0-9_'.!?₀-₉]*|\d[\d_]*|[∀∃λ]/gu;
const span = (name, text) => '<span class="' + name + '">' + escapeHtml(text) + '</span>';

export function highlightLean(source) {
  return String(source ?? '').split('\n').map(line => {
    const cut = line.indexOf('--');
    const code = cut < 0 ? line : line.slice(0, cut);
    let html = '', last = 0, declaring = false;
    for (const match of code.matchAll(token)) {
      const word = match[0];
      html += escapeHtml(code.slice(last, match.index));
      last = match.index + word.length;
      if (keywords.has(word)) { html += span('kw', word); declaring = declares.has(word); }
      else if (/^\d/.test(word)) html += span('nm', word);
      else if (declaring) { html += span('dn', word); declaring = false; }
      else html += escapeHtml(word);
    }
    return html + escapeHtml(code.slice(last)) + (cut < 0 ? '' : span('cm', line.slice(cut)));
  }).join('\n');
}

// A statement block for a page: the highlighted source in a scrolling <pre>.
export const leanBlock = source => '<pre class="lean"><code>' + highlightLean(source) + '</code></pre>';
