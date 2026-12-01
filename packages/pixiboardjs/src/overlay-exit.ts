/**
 * Exit transitions for DOM overlays. Overlays remove or hide their elements
 * synchronously, so CSS alone cannot animate them out. With an exit duration
 * set, a copy of the element is left in place for that long, marked
 * `data-state="leaving"` and ignoring input; hosts animate it in CSS, e.g.
 *
 *   .pixiboard-selection-outline[data-state="leaving"] { animation: fade-out 200ms forwards; }
 *
 * Nothing is left behind when the duration is 0 / unset or motion is reduced
 * (`board.motion.reduced()`, ADR 0020).
 */
export function leaveGhost(
  element: HTMLElement,
  duration: number | undefined,
  reducedMotion: boolean,
  parent: Element | null = element.parentElement,
): void {
  if (!duration || duration <= 0 || !parent || element.style.display === "none") return;
  if (reducedMotion) return;
  const ghost = element.cloneNode(true) as HTMLElement;
  ghost.dataset.state = "leaving";
  ghost.removeAttribute("id");
  ghost.setAttribute("aria-hidden", "true");
  ghost.tabIndex = -1;
  ghost.style.pointerEvents = "none";
  parent.appendChild(ghost);
  setTimeout(() => ghost.remove(), duration);
}
