import React, { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/fraunces/wght-italic.css";
import "./app/globals.css";
import "./app/stagesmith.css";
import "./app/splash.css";
import { ViewsShell } from "@/components/stagesmith/ViewsShell";
import { Toaster } from "@/components/ui/toaster";
import { hydrateUiTheme } from "@/hooks/useUiTheme";

function subscribe(callback: () => void) {
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
}
function Studio() {
  const query = new URLSearchParams(useSyncExternalStore(subscribe, () => location.search));
  return <ViewsShell deck={query.get("deck")} present={query.get("present")}
    from={query.get("from")}
    initialDecks={null} initialDeckBundle={null} />;
}
hydrateUiTheme();
createRoot(document.getElementById("studio")!).render(<><Studio /><Toaster /></>);
