import { render } from "solid-js/web";
import { AdminApp } from "./AdminApp";
import { App } from "./App";
import "./index.css";

const path = window.location.pathname;
render(() => (path === "/admin" || path === "/admin/" ? <AdminApp /> : <App />), document.getElementById("root")!);
