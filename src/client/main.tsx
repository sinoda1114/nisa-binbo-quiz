import { render } from "solid-js/web";
import { AdminApp } from "./AdminApp";
import { App } from "./App";
import { SoloApp } from "./SoloApp";
import "./index.css";

const path = window.location.pathname;
render(() => (path === "/admin" || path === "/admin/" ? <AdminApp /> : path === "/solo" || path === "/solo/" ? <SoloApp /> : <App />), document.getElementById("root")!);
