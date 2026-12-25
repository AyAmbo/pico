export type SideOpen = { text: string; submit: boolean; history?: boolean };
export function openSide(text = "", submit = false) {
  window.dispatchEvent(new CustomEvent<SideOpen>("pico-side", { detail: { text, submit } }));
}
