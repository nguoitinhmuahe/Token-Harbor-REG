import { forwardRef } from "react";
import { cn } from "./cn";

const base =
  "w-full rounded-lg border border-line bg-ink px-3 text-[13px] text-fg placeholder:text-dim " +
  "focus:border-mint/60 focus:outline-none focus:ring-2 focus:ring-mint/20 disabled:opacity-50";

export const Input = forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...rest }, ref) => (
  <input ref={ref} className={cn(base, "h-10", className)} {...rest} />
));
Input.displayName = "Input";

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...rest }, ref) => (
  <textarea
    ref={ref}
    className={cn(base, "min-h-24 py-2 font-mono text-[12px]", className)}
    {...rest}
  />
));
Textarea.displayName = "Textarea";

export const Select = forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...rest }, ref) => (
  <select
    ref={ref}
    className={cn(base, "h-10 appearance-none pr-8", className)}
    {...rest}
  >
    {children}
  </select>
));
Select.displayName = "Select";

export function Label({
  className,
  children,
  ...rest
}: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      className={cn("mb-1.5 block text-[12px] font-medium text-muted", className)}
      {...rest}
    >
      {children}
    </label>
  );
}
