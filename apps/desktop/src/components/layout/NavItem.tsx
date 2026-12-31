import { useState, type ComponentType } from "react";
import { NavLink } from "react-router-dom";
import { motion } from "framer-motion";
import type { IconProps } from "@phosphor-icons/react";
import Tooltip from "../shared/Tooltip";

/**
 * NavItem — a single sidebar navigation zone, after the Windows 11 rail.
 *
 *   Hit area 44×40 · visible box 36×36 · icon 18px Phosphor bold, fill when active
 *   Active:   a light wash that lifts off the see-through frame, and a short
 *             grey bar on the left that slides between items
 *   Inactive: icon --text-secondary
 *   Hover:    fainter wash, icon --text-primary
 *   Press:    scales to 0.96
 *   Tooltip floats right on hover (label is passed as prop)
 */

export interface NavItemProps {
  to: string;
  label: string;
  icon: ComponentType<IconProps>;
}

export default function NavItem({ to, label, icon: Icon }: NavItemProps) {
  const [hovered, setHovered] = useState(false);

  return (
    <Tooltip label={label} side="right">
      <NavLink
        to={to}
        end
        aria-label={label}
        data-popo-press=""
        style={{
          width: 44,
          height: 40,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textDecoration: "none",
          borderRadius: "var(--radius-button)",
          transition: "scale 150ms ease-out",
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {({ isActive }) => (
          <span
            style={{
              position: "relative",
              width: 36,
              height: 36,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: "var(--radius-button)",
              background: isActive
                ? "rgb(255 255 255 / 0.08)"
                : hovered
                  ? "rgb(255 255 255 / 0.04)"
                  : "transparent",
              transition: "background-color 120ms ease",
              cursor: "pointer",
            }}
          >
            {isActive && (
              // One bar shared by every item, so it travels to the new page.
              // MotionConfig makes it jump when animations are off.
              <motion.span
                layoutId="nav-indicator"
                aria-hidden="true"
                transition={{ type: "spring", duration: 0.3, bounce: 0 }}
                style={{
                  position: "absolute",
                  left: 0,
                  top: 10,
                  width: 3,
                  height: 16,
                  borderRadius: 2,
                  background: "var(--text-secondary)",
                }}
              />
            )}
            <Icon
              size={18}
              weight={isActive ? "fill" : "bold"}
              color={isActive || hovered ? "var(--text-primary)" : "var(--text-secondary)"}
              aria-hidden="true"
            />
          </span>
        )}
      </NavLink>
    </Tooltip>
  );
}
