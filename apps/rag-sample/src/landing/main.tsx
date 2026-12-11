import React from "react";
import { createRoot } from "react-dom/client";
import { Landing } from "./Landing";

export const mount = (el: HTMLElement) => createRoot(el).render(<React.StrictMode><Landing /></React.StrictMode>);
