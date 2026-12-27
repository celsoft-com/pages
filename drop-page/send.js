// Sends a file ahead through the platform's own uploads, for an endpoint to take by the id this answers.
// The admin and the drop page both use it, and nothing here puts a file on the site.

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const sizeOf = (bytes) =>
  bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1).replace(".0", "")} MB`;

// The platform's refusals name ids, limits in bytes and SHA-256, so each is said again for whoever added the file.
const REFUSALS = {
  401: "You are signed out. Sign in again, then add it once more.",
  404: "This site cannot take files this way yet. Its owner needs to update it.",
  429: "This site is already holding as much as you can send at once. Publish those files first, then add the rest.",
};

async function create(file, sha256) {
  const type = file.type || "application/octet-stream";
  const response = await fetch("/api/platform/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ files: [{ name: file.name, type, bytes: file.size, sha256 }] }),
  });
  if (!response.ok) throw new Error(REFUSALS[response.status] ?? "The site would not take it. Try again.");
  const [upload] = (await response.json()).uploads;
  return { ...upload, type };
}

// fetch cannot say how much of a body has gone, so this is an XMLHttpRequest.
const put = (url, file, onprogress) =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const failed = () => reject(new Error("The connection was lost before it was all sent. Add it again."));
    request.open("PUT", url);
    request.upload.onprogress = (event) => onprogress(event.total ? event.loaded / event.total : 0);
    request.onload = () => (request.status === 200 ? resolve() : failed());
    request.onerror = failed;
    request.send(file);
  });

export async function sendAhead(file, onprogress = () => {}) {
  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new Error("It could not be read. If it is a folder, open it and add the files inside.");
  }
  const { upload, url, type } = await create(file, hex(await crypto.subtle.digest("SHA-256", bytes)));
  bytes = null;
  await put(url, file, onprogress);
  return { upload, type };
}
