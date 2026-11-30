import { useEffect, useRef, type CSSProperties } from 'react';

/**
 * Petit éditeur de texte riche (gras, italique, souligné, liste, lien) pour un bloc de
 * contenu : il ne connaît que sa valeur et son onChange. (Le champ « richtext » de Puck lit
 * et écrit sa valeur par le nom du champ dans le formulaire : dans une liste de blocs, il
 * visait la liste entière et l'effaçait.)
 */
const TOOLS: { cmd: string; label: string; title: string; style?: CSSProperties }[] = [
  { cmd: 'bold', label: 'G', title: 'Gras', style: { fontWeight: 700 } },
  { cmd: 'italic', label: 'I', title: 'Italique', style: { fontStyle: 'italic' } },
  { cmd: 'underline', label: 'S', title: 'Souligné', style: { textDecoration: 'underline' } },
  { cmd: 'insertUnorderedList', label: '•', title: 'Liste à puces' },
  { cmd: 'createLink', label: 'Lien', title: 'Lien sur le texte sélectionné' },
  { cmd: 'removeFormat', label: 'Effacer', title: 'Retirer la mise en forme' },
];

/** HTML gardé : balises de mise en forme simples, liens http(s) ou relatifs, rien d'autre. */
function clean(html: string) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const ok = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'A', 'DIV', 'SPAN']);
  const walk = (n: Node) => {
    for (const c of [...n.childNodes]) {
      if (c.nodeType === Node.ELEMENT_NODE) {
        const e = c as HTMLElement;
        if (!ok.has(e.tagName)) {
          e.replaceWith(...e.childNodes);
          walk(n);
          return;
        }
        for (const a of [...e.attributes]) {
          const keep = e.tagName === 'A' && a.name === 'href' && /^(https?:\/\/|\/|#|mailto:)/i.test(a.value);
          if (!keep) e.removeAttribute(a.name);
        }
        if (e.tagName === 'A') {
          e.setAttribute('target', '_blank');
          e.setAttribute('rel', 'noopener');
        }
        walk(e);
      }
    }
  };
  walk(tpl.content);
  const out = tpl.innerHTML.trim();
  return out === '<br>' ? '' : out;
}

export function RichText({ value, onChange, placeholder = 'Texte…' }: { value: string; onChange: (html: string) => void; placeholder?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(value);
  // Valeur changée de l'extérieur (annuler, autre œuvre) : on la remet ; pas pendant la frappe.
  useEffect(() => {
    const el = ref.current;
    if (!el || value === last.current) return;
    last.current = value;
    if (document.activeElement !== el) el.innerHTML = value;
  }, [value]);
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const emit = () => {
    const html = clean(ref.current?.innerHTML ?? '');
    last.current = html;
    onChange(html);
  };
  const run = (cmd: string) => {
    ref.current?.focus();
    if (cmd === 'createLink') {
      const url = window.prompt('Adresse du lien (https://…)');
      if (!url) return;
      document.execCommand('createLink', false, url);
    } else document.execCommand(cmd);
    emit();
  };
  return (
    <div className="bo-rich">
      <div className="bo-rich__bar">
        {TOOLS.map((t) => (
          <button key={t.cmd} type="button" title={t.title} style={t.style} onMouseDown={(e) => e.preventDefault()} onClick={() => run(t.cmd)}>
            {t.label}
          </button>
        ))}
      </div>
      <div
        ref={ref}
        className="bo-rich__area"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        data-placeholder={placeholder}
        onInput={emit}
        onBlur={() => {
          // Mise au propre à la sortie du champ (HTML gardé seulement).
          if (ref.current) ref.current.innerHTML = last.current;
        }}
        onPaste={(e) => {
          // Collage : texte seul (pas de styles d'un traitement de texte).
          e.preventDefault();
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
        }}
      />
    </div>
  );
}
