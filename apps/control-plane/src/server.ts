import express from "express";
import { api } from "./api/routes.js";
import { renderShell } from "./ui/shell.js";

const app = express();
app.use(express.json({ limit: "2mb" }));

app.use("/api", api);
app.get("/", (_req, res) => {
  res.type("html").send(renderShell());
});

const port = Number(process.env.ALIBI_CP_PORT ?? 4100);
const host = process.env.ALIBI_CP_HOST ?? "127.0.0.1";

if (process.env.NODE_ENV !== "test") {
  app.listen(port, host, () => {
    console.log(`Alibi control plane http://${host}:${port}`);
  });
}

export { app };
