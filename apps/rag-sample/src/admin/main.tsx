import React from "react";
import { createRoot } from "react-dom/client";
import { GencowProvider } from "@gencow/react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import App from "./App";
import { apiClient } from "@/lib/client";

export function mount(el: HTMLElement) {
  createRoot(el).render(
    <React.StrictMode>
      <GencowProvider apiClient={apiClient}>
        <TooltipProvider>
          <App />
          <Toaster position="bottom-center" />
        </TooltipProvider>
      </GencowProvider>
    </React.StrictMode>,
  );
}
