import { createRoot } from "react-dom/client";
import { App } from "@/components/flyingtomato/app";
import { installFaultLog } from "@/lib/flyingtomato/fault";
import "../android/web/app.css";

installFaultLog();
const root = document.getElementById("root");
if (!root) throw new Error("Missing root");
createRoot(root).render(<App />);
