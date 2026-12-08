import { useState, type FocusEvent } from "react";

/**
 * True while keyboard or programmatic focus is inside the element the
 * returned handlers are spread on.
 *
 * For controls revealed on hover (row and card actions): they stay in
 * the tab order, so they must also show while one of them has focus,
 * or a keyboard user tabs onto a button they cannot see.
 */
export function useFocusWithin(): [
  boolean,
  {
    onFocus: () => void;
    onBlur: (event: FocusEvent<HTMLElement>) => void;
  },
] {
  const [focused, setFocused] = useState(false);
  return [
    focused,
    {
      onFocus: () => setFocused(true),
      onBlur: (event) => {
        // Focus moving between two children of the same element.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setFocused(false);
      },
    },
  ];
}
