import { mount } from "svelte";
import "./service-dark/tokens.css";
import "./service-dark/bundle.css";
import DropPage from "./DropPage.svelte";

const light = matchMedia("(prefers-color-scheme: light)");
const follow = () => (document.documentElement.dataset.theme = light.matches ? "light" : "dark");
light.addEventListener("change", follow);
follow();

mount(DropPage, { target: document.getElementById("app"), props: { drop: location.pathname.split("/").pop() } });
