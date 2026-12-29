import { makeStyles, mergeClasses, shorthands, tokens, type FluentProviderCustomStyleHooks } from "@fluentui/react-components";
import { POP } from "./motion";

// Fluent controls get the material of the logos: the accent button is the
// coloured shape itself (a diagonal gradient in the app's tones with a light
// upper edge and a glow below), the plain button a small pane of glass.
// Layout, sizes and behaviour stay Fluent's.
const useStyles = makeStyles({
  primary: {
    backgroundImage: "linear-gradient(135deg, var(--nx-tint) 0%, color-mix(in srgb, var(--nx-tint) 35%, var(--nx-deep)) 100%)",
    boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.32), inset 0 0 0 1px rgba(255, 255, 255, 0.08), 0 1px 2px color-mix(in srgb, var(--nx-deep) 30%, transparent), 0 5px 12px -5px color-mix(in srgb, var(--nx-tint) 60%, transparent)",
    ...shorthands.borderColor("transparent"),
    backgroundOrigin: "border-box",
    ":hover": {
      ...shorthands.borderColor("transparent"),
      backgroundImage: "linear-gradient(135deg, color-mix(in srgb, var(--nx-tint) 78%, var(--nx-deep)) 0%, var(--nx-deep) 100%)",
    },
    ":hover:active": { backgroundImage: "none", backgroundColor: "var(--nx-deep)", boxShadow: "inset 0 1px 3px rgba(0, 0, 0, 0.28)" },
  },
  secondary: {
    boxShadow: `inset 0 1px 0 var(--nx-highlight), 0 1px 2px ${tokens.colorNeutralStroke3}`,
  },
  input: {
    boxShadow: `inset 0 1px 2px ${tokens.colorNeutralStroke3}`,
  },
  // Narrow comboboxes (font size) must not push their chevron out of the box.
  comboInput: { minWidth: 0, width: "100%" },
  comboRoot: { boxSizing: "border-box" },
  // A button gives way a little when pressed and springs back.
  press: {
    transitionProperty: "background, border, color, box-shadow, scale",
    transitionDuration: "0.14s, 0.14s, 0.14s, 0.2s, 0.26s",
    transitionTimingFunction: `ease, ease, ease, ease, ${POP}`,
    ":hover:active": { scale: "0.95", transitionDuration: "0.14s, 0.14s, 0.14s, 0.2s, 0.07s" },
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0.01ms", ":hover:active": { scale: "none", transitionDuration: "0.01ms" } },
  },
  field: {
    transitionProperty: "border-color, box-shadow, background-color",
    transitionDuration: "0.16s",
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0.01ms" },
  },
});

function useButtonGlass(state: unknown) {
  const s = useStyles();
  const st = state as { appearance?: string; disabled?: boolean; disabledFocusable?: boolean; root: { className?: string } };
  if (st.disabled || st.disabledFocusable) return;
  st.root.className = mergeClasses(st.root.className, s.press, st.appearance === "primary" && s.primary, st.appearance === "secondary" && s.secondary);
}

function useInputGlass(state: unknown) {
  const s = useStyles();
  const st = state as { root: { className?: string } };
  st.root.className = mergeClasses(st.root.className, s.input, s.field);
  showsList(state);
}

function useComboGlass(state: unknown) {
  const s = useStyles();
  const st = state as { root: { className?: string }; input?: { className?: string } };
  st.root.className = mergeClasses(st.root.className, s.input, s.field, s.comboRoot);
  if (st.input) st.input.className = mergeClasses(st.input.className, s.comboInput);
  showsList(state);
}

// Surfaces that Fluent hides before it takes them out of the page say so:
// that is the moment they leave (motion.ts).
const shown = (slot: object | undefined, is: boolean) => slot && Object.assign(slot, { "data-shown": is });

function showsList(state: unknown) {
  const st = state as { listbox?: object; open?: boolean };
  shown(st.listbox, !!st.open);
}

function useDialogShown(state: unknown) {
  const st = state as { root: object; backdrop?: object; open: boolean };
  shown(st.root, st.open);
  shown(st.backdrop, st.open);
}

function useTooltipShown(state: unknown) {
  const st = state as { content: object; visible: boolean };
  shown(st.content, st.visible);
}

function useToastShown(state: unknown) {
  const st = state as { root: object; visible: boolean };
  shown(st.root, st.visible);
}

export const glassStyleHooks: FluentProviderCustomStyleHooks = {
  useButtonStyles_unstable: useButtonGlass,
  useToggleButtonStyles_unstable: useButtonGlass,
  useMenuButtonStyles_unstable: useButtonGlass,
  useInputStyles_unstable: useInputGlass,
  useComboboxStyles_unstable: useComboGlass,
  useDropdownStyles_unstable: useInputGlass,
  useDialogSurfaceStyles_unstable: useDialogShown,
  useTooltipStyles_unstable: useTooltipShown,
  useToastContainerStyles_unstable: useToastShown,
};
