import React, { useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";

/**
 * Reusable delayed hover/focus tooltip rendered in a portal so it is never
 * clipped by overflow containers or occluded by map layers.
 */
export function HoverTooltip({
  title,
  content,
  delay = 550,
  placement = "bottom",
  className = "",
  style,
  block = false,
  children,
}) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, resolvedPlacement: placement });
  const triggerRef = useRef(null);
  const tooltipRef = useRef(null);
  const timerRef = useRef(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setVisible(false);
  }, [clearTimer]);

  const computePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const tipWidth = tooltipRef.current?.offsetWidth || 250;
    const tipHeight = tooltipRef.current?.offsetHeight || 68;
    const margin = 10;
    const gap = 8;

    let resolved = placement;
    let top = 0;
    let left = 0;

    if (placement === "top" && rect.top - tipHeight - gap < margin) {
      resolved = "bottom";
    } else if (placement === "bottom" && rect.bottom + tipHeight + gap > window.innerHeight - margin) {
      resolved = "top";
    } else if (placement === "left" && rect.left - tipWidth - gap < margin) {
      resolved = "right";
    } else if (placement === "right" && rect.right + tipWidth + gap > window.innerWidth - margin) {
      resolved = "left";
    }

    if (resolved === "bottom") {
      top = rect.bottom + gap;
      left = rect.left + rect.width / 2 - tipWidth / 2;
    } else if (resolved === "top") {
      top = rect.top - tipHeight - gap;
      left = rect.left + rect.width / 2 - tipWidth / 2;
    } else if (resolved === "left") {
      top = rect.top + rect.height / 2 - tipHeight / 2;
      left = rect.left - tipWidth - gap;
    } else {
      top = rect.top + rect.height / 2 - tipHeight / 2;
      left = rect.right + gap;
    }

    left = Math.max(margin, Math.min(left, window.innerWidth - tipWidth - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - tipHeight - margin));

    setCoords({ top, left, resolvedPlacement: resolved });
  }, [placement]);

  const scheduleShow = useCallback(() => {
    if (!content && !title) return;
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: none)").matches
    ) {
      return;
    }
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      computePosition();
      setVisible(true);
    }, delay);
  }, [content, title, delay, clearTimer, computePosition]);

  useEffect(() => {
    if (!visible) return;
    // Refine once rendered so measured tipWidth/tipHeight are exact
    const raf = window.requestAnimationFrame(computePosition);
    const onScrollOrResize = () => hide();
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [visible, computePosition, hide]);

  useEffect(() => {
    return () => clearTimer();
  }, [clearTimer]);

  if (!content && !title) {
    return children;
  }

  return (
    <span
      ref={triggerRef}
      style={style}
      onMouseEnter={scheduleShow}
      onMouseLeave={hide}
      onMouseDown={hide}
      onFocus={scheduleShow}
      onBlur={hide}
      className={`${block ? "block w-full" : "inline-flex"} ${className}`}
    >
      {children}
      {visible &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            style={{
              position: "fixed",
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              zIndex: 1300,
            }}
            className="pointer-events-none max-w-[270px] rounded-lg border border-slate-700/80 bg-[#061b32]/95 px-3 py-2 text-left text-[11px] leading-relaxed text-slate-100 shadow-xl backdrop-blur-xs transition-opacity duration-150"
          >
            {title && (
              <div className="mb-0.5 font-semibold text-emerald-300 tracking-tight">
                {title}
              </div>
            )}
            {content && <div className="font-normal text-slate-200">{content}</div>}
          </div>,
          document.body
        )}
    </span>
  );
}

export default HoverTooltip;
