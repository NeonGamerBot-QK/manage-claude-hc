declare module "*.html" {
    const index: import("bun").HTMLBundle;
    export default index;
}

declare module "*.css";
