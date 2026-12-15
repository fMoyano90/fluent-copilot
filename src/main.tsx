import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { appVersion } from "./version";

function App() {
  const [status, setStatus] = useState("Checking app version…");

  useEffect(() => {
    appVersion().then(
      (version) => setStatus(`Ready to start. Version ${version}`),
      () => setStatus("Could not verify the app version. Restart Fluent Copilot."),
    );
  }, []);

  return (
    <main>
      <h1>Fluent Copilot</h1>
      <output>{status}</output>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing app root");
createRoot(root).render(<App />);
