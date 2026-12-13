import { copyFile, mkdir } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
for (const name of ["aanmelden", "inloggen"]) {
  const page = new URL(name + "/", dist);
  await mkdir(page, { recursive: true });
  await copyFile(new URL("index.html", dist), new URL("index.html", page));
}
