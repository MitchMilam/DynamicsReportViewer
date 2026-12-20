// Saves a generated file. In `npm run dev` with ?devsave=1 in the URL the
// file is posted to the dev server instead (used for automated checks).

export function download(data: BlobPart, type: string, fileName: string): void {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("devsave")) {
    void fetch(`/__save?name=${encodeURIComponent(fileName)}`, { method: "POST", body: blob });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
