/**
 * Shared motion values.
 *
 * Popovers anchored below a trigger (Select, MultiSelect, AppPicker and
 * the History date and app filters) open by fading in while they settle
 * 4px down, away from the trigger, and close faster than they open. One
 * definition, so the five never drift apart again: they had two different
 * durations and curves, and closed as slowly as they opened.
 *
 * The 4px travel is a transform, so MotionConfig reducedMotion="user"
 * (main.tsx) leaves only the fade under the OS reduced-motion setting.
 * Spread onto the popover's motion element: `<motion.div {...popoverMotion}>`.
 */
export const popoverMotion = {
  initial: { opacity: 0, y: -4 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.16, ease: [0.25, 1, 0.5, 1] },
  },
  exit: {
    opacity: 0,
    y: -4,
    transition: { duration: 0.12, ease: [0.25, 1, 0.5, 1] },
  },
} as const;
