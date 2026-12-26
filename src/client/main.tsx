import { render } from "solid-js/web";
import { AdminApp } from "./AdminApp";
import { App } from "./App";
import { SoloApp } from "./SoloApp";
import { PresenterApp } from "./PresenterApp";
import { enableWebFonts } from "./web-fonts";
import "./index.css";

enableWebFonts();

const path = window.location.pathname;
render(() => (path === "/admin" || path === "/admin/" ? <AdminApp /> : path === "/solo" || path === "/solo/" ? <SoloApp /> : path === "/presenter" || path === "/presenter/" ? <PresenterApp /> : <App />), document.getElementById("root")!);
