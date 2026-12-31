import { useMemo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, useColorScheme, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";

// The colors of `apps/desktop/src/index.css`. The font is the one of the system, so that its size follows what the person has set.
const LIGHT = { canvas: "#FAF9F6", box: "#FFFFFF", label: "#1A1918", second: "rgba(26, 25, 24, 0.66)", line: "rgba(26, 25, 24, 0.12)", fill: "rgba(26, 25, 24, 0.06)", accent: "#2563EB", onAccent: "#FFFFFF", warning: "#915A0D", bad: "#B42F2F" };
const DARK: typeof LIGHT = { canvas: "#18181A", box: "#202023", label: "#EDEDEF", second: "rgba(237, 237, 239, 0.66)", line: "rgba(255, 255, 255, 0.12)", fill: "rgba(255, 255, 255, 0.08)", accent: "#4D8BFF", onAccent: "#000000", warning: "#E5A024", bad: "#FF8A84" };
export type Colors = typeof LIGHT;
export const useColors = (): Colors => (useColorScheme() === "dark" ? DARK : LIGHT);

export function Box({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return <View style={[styles.box, { backgroundColor: colors.box, borderColor: colors.line }, style]}>{children}</View>;
}

type Look = "title" | "head" | "body" | "small" | "warning" | "bad";
export function Words({ children, look = "body", style, live, selectable }: { selectable?: boolean; children: ReactNode; look?: Look; style?: StyleProp<TextStyle>; /** Read out when it changes. */ live?: boolean }) {
  const colors = useColors(), color = look === "small" ? colors.second : look === "warning" ? colors.warning : look === "bad" ? colors.bad : colors.label;
  return <Text selectable={selectable} accessibilityRole={look === "title" || look === "head" ? "header" : undefined} accessibilityLiveRegion={live ? "polite" : undefined} style={[styles[look], { color }, style]}>{children}</Text>;
}

export function Button({ label, onPress, main, bad, disabled, hint }: { label: string; onPress(): void; main?: boolean; bad?: boolean; disabled?: boolean; /** What it is for, when the label alone does not say it to somebody who listens. */ hint?: string }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={hint ? `${label}: ${hint}` : label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, { backgroundColor: main ? colors.accent : colors.fill, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
      <Text style={[styles.buttonText, { color: main ? colors.onAccent : bad ? colors.bad : colors.label }]}>{label}</Text>
    </Pressable>
  );
}

/** A box to tick, with its words. All of it can be pressed. */
export function Check({ label, checked, onPress, children }: { label: string; checked: boolean; onPress(): void; children: ReactNode }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked }} onPress={onPress} style={({ pressed }) => [styles.check, { opacity: pressed ? 0.7 : 1 }]}>
      <View style={[styles.tick, { borderColor: checked ? colors.accent : colors.second, backgroundColor: checked ? colors.accent : "transparent" }]}>{checked && <Text style={[styles.mark, { color: colors.onAccent }]}>✓</Text>}</View>
      <View style={styles.grow}>{children}</View>
    </Pressable>
  );
}

export function Field(props: TextInputProps) {
  const colors = useColors(), look = useMemo(() => ({ color: colors.label, borderColor: colors.line, backgroundColor: colors.canvas }), [colors]);
  return <TextInput placeholderTextColor={colors.second} textAlignVertical="top" {...props} style={[styles.field, look, props.style]} />;
}

/** Side by side when there is room, and below each other with a large text. */
export const Row = ({ children }: { children: ReactNode }) => <View style={styles.row}>{children}</View>;

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 11, padding: 16, gap: 12 },
  title: { fontSize: 28, fontWeight: "600" },
  head: { fontSize: 17, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 14, lineHeight: 20 },
  warning: { fontSize: 14, lineHeight: 20 },
  bad: { fontSize: 14, lineHeight: 20 },
  button: { minHeight: 44, minWidth: 44, borderRadius: 7, paddingHorizontal: 16, paddingVertical: 10, alignItems: "center", justifyContent: "center" },
  buttonText: { fontSize: 16, fontWeight: "500", textAlign: "center" },
  check: { flexDirection: "row", gap: 12, minHeight: 44, alignItems: "flex-start" },
  tick: { width: 24, height: 24, borderWidth: 2, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  mark: { fontSize: 15, lineHeight: 19, fontWeight: "700" },
  grow: { flex: 1, gap: 2 },
  field: { borderWidth: 1, borderRadius: 7, padding: 12, fontSize: 16, minHeight: 44 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
