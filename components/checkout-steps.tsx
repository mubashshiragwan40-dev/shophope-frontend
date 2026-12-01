// components/checkout-steps.tsx
import type { ReactElement } from "react";

interface StepItem {
  full: string;
  short: string;
}

export const CHECKOUT_STEPS: StepItem[] = [
  { full: "Shopping Cart", short: "Cart" },
  { full: "Checkout", short: "Checkout" },
  { full: "Order Complete", short: "Complete" },
];

interface CheckoutStepsProps {
  current: number;
}

export default function CheckoutSteps({ current }: CheckoutStepsProps): ReactElement {
  return (
    <nav aria-label="Checkout progress" className="w-full overflow-hidden">
      <ol className="flex items-center justify-center gap-1.5 sm:gap-4 text-[11px] sm:text-[13px] font-semibold uppercase tracking-wider">
        {CHECKOUT_STEPS.map((step: StepItem, index: number) => {
          const active: boolean = index === current;
          const done: boolean = index < current;
          const isLast: boolean = index === CHECKOUT_STEPS.length - 1;

          const circleClass: string = active
            ? "bg-[#e91e63] text-white ring-4 ring-[#e91e63]/15"
            : done
              ? "bg-[#212529] text-white"
              : "bg-[#f1f5f9] text-[#6c757d] border border-[#dee2e6]";

          const labelClass: string = active
            ? "text-[#e91e63]"
            : done
              ? "text-[#212529]"
              : "text-[#6c757d]";

          return (
            <li
              key={step.full}
              aria-current={active ? "step" : undefined}
              className="flex items-center gap-1.5 sm:gap-4 min-w-0"
            >
              <span className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
                <span
                  className={`w-6 h-6 sm:w-7 sm:h-7 shrink-0 rounded-full flex items-center justify-center text-[11px] sm:text-[12px] font-bold transition-colors ${circleClass}`}
                >
                  {done ? "✓" : index + 1}
                </span>
                <span className={`${labelClass} truncate`}>
                  <span className="sm:hidden">{step.short}</span>
                  <span className="hidden sm:inline">{step.full}</span>
                </span>
              </span>
              {!isLast && (
                <span aria-hidden="true" className="block w-4 sm:w-10 h-px bg-[#dee2e6] shrink-0" />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}