import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { groupHex } from "@/lib/flyingtomato/crypto";

export function Button({
  variant = "primary",
  className = "",
  type,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" | "danger" }) {
  const tone =
    variant === "primary"
      ? "bg-clove text-ink"
      : variant === "danger"
        ? "bg-danger text-white border border-danger-line"
        : "bg-transparent text-clove";
  return (
    <button
      {...props}
      type={type ?? "button"}
      className={`inline-flex min-h-12 min-w-11 items-center justify-center gap-2 rounded-full px-5 text-base font-medium disabled:opacity-40 ${tone} ${className}`}
    />
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl bg-surface p-4 ${className}`}>{children}</section>;
}

export function Label({ children }: { children: ReactNode }) {
  return <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">{children}</span>;
}

export function TextField({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="block">
      <Label>{label}</Label>
      <input
        {...props}
        className={`min-h-12 w-full rounded-xl border border-line bg-bg px-3 text-base text-fg outline-none ${props.className ?? ""}`}
      />
    </label>
  );
}

export function Area({ label, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string }) {
  return (
    <label className="block">
      <Label>{label}</Label>
      <textarea
        {...props}
        className={`min-h-28 w-full rounded-xl border border-line bg-bg px-3 py-3 text-base text-fg outline-none ${props.className ?? ""}`}
      />
    </label>
  );
}

export function Fingerprint({ value }: { value: string }) {
  return <p className="font-mono text-xs leading-relaxed break-all text-fg">{groupHex(value)}</p>;
}

export function clock(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
