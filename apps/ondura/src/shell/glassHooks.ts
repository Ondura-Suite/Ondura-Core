import { makeStyles, mergeClasses, shorthands, tokens, type FluentProviderCustomStyleHooks } from "@fluentui/react-components";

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
});

function useButtonGlass(state: unknown) {
  const s = useStyles();
  const st = state as { appearance?: string; disabled?: boolean; disabledFocusable?: boolean; root: { className?: string } };
  if (st.disabled || st.disabledFocusable) return;
  if (st.appearance === "primary") st.root.className = mergeClasses(st.root.className, s.primary);
  else if (st.appearance === "secondary") st.root.className = mergeClasses(st.root.className, s.secondary);
}

function useInputGlass(state: unknown) {
  const s = useStyles();
  const st = state as { root: { className?: string } };
  st.root.className = mergeClasses(st.root.className, s.input);
}

function useComboGlass(state: unknown) {
  const s = useStyles();
  const st = state as { root: { className?: string }; input?: { className?: string } };
  st.root.className = mergeClasses(st.root.className, s.input, s.comboRoot);
  if (st.input) st.input.className = mergeClasses(st.input.className, s.comboInput);
}

export const glassStyleHooks: FluentProviderCustomStyleHooks = {
  useButtonStyles_unstable: useButtonGlass,
  useToggleButtonStyles_unstable: useButtonGlass,
  useMenuButtonStyles_unstable: useButtonGlass,
  useInputStyles_unstable: useInputGlass,
  useComboboxStyles_unstable: useComboGlass,
  useDropdownStyles_unstable: useInputGlass,
};
