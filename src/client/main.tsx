import { render } from "solid-js/web";
import { AdminApp } from "./AdminApp";
import { App } from "./App";
import "./index.css";

render(() => (window.location.pathname.startsWith("/admin") ? <AdminApp /> : <App />), document.getElementById("root")!);
