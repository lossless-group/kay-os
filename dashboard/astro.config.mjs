// @ts-check
import { defineConfig } from "astro/config";
import node from "@astrojs/node";

// Local-only: the dashboard shows Michael's whole contact map, so it listens on
// 127.0.0.1 and nowhere else. Data lives in ~/.local/share/kay-os/contacts/.
export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  server: { host: "127.0.0.1", port: 4321 },
  devToolbar: { enabled: false },
});
