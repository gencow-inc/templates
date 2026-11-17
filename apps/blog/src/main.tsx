import React from "react";
import { createRoot } from "react-dom/client";
import { GencowProvider } from "@gencow/react";
import App from "./App";
import { apiClient } from "./lib/gencow";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <GencowProvider apiClient={apiClient}>
      <App />
    </GencowProvider>
  </React.StrictMode>,
);
