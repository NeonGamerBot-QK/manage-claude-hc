import type { ButtonHTMLAttributes } from "react";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: "default" | "outline" | "ghost" | "destructive";
    size?: "default" | "sm" | "icon" | "icon-sm";
}

/** shadcn-style button. `icon` sizes render a square icon-only button. */
export function Button({ variant = "default", size = "default", className = "", type = "button", ...props }: ButtonProps) {
    const variantClass = variant === "default" ? "" : `btn-${variant}`;
    const sizeClass = size === "sm" ? "btn-sm" : size === "icon" ? "btn-icon" : size === "icon-sm" ? "btn-icon btn-sm" : "";
    return <button type={type} className={`btn ${variantClass} ${sizeClass} ${className}`} {...props} />;
}
