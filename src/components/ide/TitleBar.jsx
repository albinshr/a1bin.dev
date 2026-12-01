import { SITE } from "../../content/site.js";

// macOS-style title bar: traffic lights, domain. The red dot links to X;
// the yellow dot drops the IDE like a curtain.
export default function TitleBar({ onClose }) {
  const xUrl = SITE.socials.find((s) => s.name === "x")?.url;

  return (
    <header className="titlebar">
      <div className="titlebar__lights">
        <a
          className="titlebar__dot titlebar__dot--close"
          href={xUrl}
          target="_blank"
          rel="noreferrer"
          aria-label="open x profile"
        />
        <button
          className="titlebar__dot titlebar__dot--min"
          onClick={onClose}
          aria-label="minimize window"
        />
        <span className="titlebar__dot titlebar__dot--max" aria-hidden="true" />
      </div>
      <span className="titlebar__title">{SITE.domain}</span>
    </header>
  );
}
