import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Button, Input, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, Slider, Spinner, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { Add16Regular, ArrowDown16Regular, ArrowUp16Regular, Checkmark16Regular, Dismiss16Regular, RecordStop24Regular } from "@fluentui/react-icons";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { fade, useRowIds } from "../../shell/motion";
import { DocumentTitle, useCloudAutoSave } from "../../shell/cloud";
import { Backstage, type BackstageStart, DocumentInfo, StatusBar, useUnsavedPrompt } from "../../shell/office";
import { buildSheetTemplate, sheetTemplates } from "./templates";
import { useNotify } from "../../shell/notify";
import { readClipboardText, writeClipboardText } from "../../shell/contextMenu";
import { splashDone } from "../../shell/splash";
import { api, errorMessage, isTauri } from "../../lib/api";
import { ERROR_TEXT } from "./formula";
import { runPrintJob, type PrintJob } from "../../lib/print";
import { addRecent, baseName, extOf, guardClose, initialFile, lossMessage, officeInvoke, openDocumentWindow, openTemplateWindow, pickOpenPath, pickPdfPath, pickSavePath, setWindowTitle, takeTemplate, withoutExt, openProtected } from "../../lib/office";
import { Grid, type Editing, type GridHandle, type Selection, selRanges, selRect } from "./Grid";
import { AccessibilityPane, AltTextDialog } from "../../shell/a11y";
import { checkBook } from "./a11y";
import { MacroDialog, loadMacros, storeMacro } from "../../shell/macros";
import { SheetRecorder, formatDiff, runSheetMacro } from "./macros";
import { SHEET_MACRO_REFERENCE, SHEET_MACRO_TEMPLATE } from "./macroHelp";
import { SheetsRibbon, type BorderPreset } from "./SheetsRibbon";
import { type Scalar, colName, fromDisplayFormula, germanName, isError, parse, toDisplayFormula } from "./formula";
import { FormulaAssist, acceptSuggestion, assistCount, pickIndex } from "./assist";
import { TOTALS_FUNCTIONS, tableAt } from "./tables";
import { DataTableDialog, GoalSeekDialog, ResultDialog, ScenarioManager, type SolverForm, SolverDialog, parseCell, parseRefs, refText } from "./whatifDialogs";
import { type Constraint, goalSeek, solve } from "./whatif";
import { convertToRange, createTable, renameTable, resizeTable, setTableOption, setTotalsFunction, setTotalsRow, tableEdit } from "./tableOps";
import { changeDecimals, editText, formatValue, isDateFormat, parseInput } from "./format";
import {
  type Book,
  type CalcResult,
  type CellStyle,
  type ClipBlock,
  type Rect,
  type RustWorkbook,
  type SCell,
  MAX_COLS,
  MAX_ROWS,
  a1,
  calculate,
  clearRange,
  copyBlock,
  fillSeries,
  fromRust,
  internStyle,
  key,
  mergeAt,
  newBook,
  newSheet,
  parseRange,
  pasteBlock,
  rangeName,
  renameSheet,
  setCells,
  shiftAxis,
  sortRange,
  styleRange,
  toRust,
  unkey,
  usedRange,
  withSheet,
} from "./model";
import { sampleBook } from "./sample";
import { type ShapeTextStyle, type CondFormat, type CondRule, type DefinedName, type Scenario, type SheetObject, evalContext, evaluatorWith, newObjectId, parsed, spillInfo } from "./model";
import { type PivotOptions, sheetFilters, applyFilter, buildPivot, chartFromRange, chartRange, forecastChart, condFormatting, currentRegion, displayText, filterValues, pivotItems, resolveChart, sparklines, validate, validationAt, validationList } from "./features";
import { CondDialog, type CondKind, FilterMenu, NameDialog, NameManager, PivotDialog, RulesDialog, SparklineDialog, TableDialog, ValidationDialog, validName } from "./dialogs";
import type { Validation } from "./model";
import type { CondAction } from "./SheetsRibbon";
import { type Chart, type ChartKind } from "../chart/ChartView";
import { TextDialog } from "../text/dialogs";
import { evaluate } from "./formula";
import { cellsToRanges } from "./ribbonTools";
import { AdvancedFilterDialog, CELL_STYLES, CreateNamesDialog, CustomSortDialog, GoToDialog, MoveCopyDialog, type PasteMode, SeriesDialog, type SpecialKind, StatsDialog, SubtotalDialog, type Watch, WatchPane, addSubtotals, advancedMatches, applyCellStyle, forecastSheet, namesFromSelection, pasteSpecial, removeSubtotals, seriesValues, sortByKeys, specialCells, workbookStats } from "./ribbonTools";
import { SheetSpellingDialog } from "./spelling";
import { PageLayoutView, PageObjects, PrintCell } from "./pageLayoutView";
import { IconsDialog, iconPng } from "../slides/slidesExtras";
import { FieldsDialog, captureScreen } from "../text/insertTools";
import { type Protection, parseA1 } from "./model";
import { PROTECTED_MESSAGE, checkPassword, formulaHidden, protectionFor, rangeLocked } from "./protect";
import { LinkDialog, type LinkForm, NoteDialog, ProtectDialog, UnprotectDialog, linkForm, linkTarget, placeOf } from "./reviewDialogs";
import { DEFAULT_PAGE, type PageSetup, type SheetState, DEFAULT_COL, DEFAULT_ROW } from "./model";
import { pageCss, pageOf, paperMm, printPages } from "./pageLayout";
import { type PageTab, PageSetupDialog } from "./pageDialog";
import { type Arrow, ERROR_HELP, dependentArrows, evaluateStep, nextError, precedentArrows } from "./audit";
import { type SplitOptions, flashFill, splitText } from "./dataTools";
import { EvaluateDialog, TextToColumnsDialog } from "./toolDialogs";
import "./sheets.css";
import { RecoveryBar, useAutoRecover, type Snapshot } from "../../lib/recovery";
import { announceMentions } from "../../lib/mentions";
import { cssColor } from "../../lib/css";
import { tl, tlc, LOCALE } from "../../lib/i18n";
import type { DataQuery, SheetView } from "./model";
import type { SheetExtra } from "./SheetsRibbon";
import { CommentsPane, ConsolidateDialog, FindReplaceDialog, type FindOptions, NumberFormatDialog, ShapeBody, SheetViewsDialog, SlicerBody, SlicerDialog, consolidate, findCells, isCheckbox, replaceIn } from "./sheetExtras";
import { QueryDialog, type Table as QueryTable, runQuery } from "./dataQuery";
import { allowSources, knownSource } from "./querySources";
import { askConfirm } from "../../shell/confirm";
import { ShapeDialog } from "../text/textExtras";
import type { ShapeAttrs } from "../text/layout";
import { stepZoom, useWheelZoom } from "../../shell/wheelZoom";
import { ZoomResetButton } from "../../shell/zoomReset";
import { least, most } from "../../lib/extremes";
import { TONES } from "../../shell/tones";

const COLOR = TONES.sheets.base;

const useStyles = makeStyles({
  root: { height: "100%", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  work: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    margin: "0 8px",
    borderRadius: tokens.borderRadiusLarge,
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow4,
    position: "relative",
  },
  gridWrap: { flex: 1, minHeight: 0, display: "flex", position: "relative", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  find: {
    position: "absolute",
    top: "48px",
    right: "24px",
    zIndex: 40,
    display: "flex",
    gap: "4px",
    alignItems: "center",
    padding: "8px",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow16,
  },
  loading: { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, backgroundColor: "rgba(0,0,0,0.04)" },
  zoom: { display: "flex", alignItems: "center", gap: "6px", marginLeft: "auto" },
});

interface Loaded {
  workbook: RustWorkbook;
  warnings: string[];
}

interface History {
  past: Book[];
  future: Book[];
}

const one = (r: number, c: number): Selection => ({ anchor: { r, c }, focus: { r, c } });

/** Characters after which a click inserts a reference into a formula. */
const REF_TRIGGER = /[=(;,+\-*/^&<>:]\s*$/;

export function SheetsApp() {
  const s = useStyles();
  const notify = useNotify();
  const unsaved = useUnsavedPrompt();

  const [book, setBookState] = useState<Book>(() => (isTauri ? newBook() : sampleBook()));
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const [path, setPath] = useState<string | null>(null);
  /** Password of a protected document (kept for saving). */
  const [password, setPassword] = useState<string | null>(null);
  const [savedBook, setSavedBook] = useState<Book>(book);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>(one(0, 0));
  const [editing, setEditing] = useState<Editing | null>(null);
  const [caret, setCaret] = useState(0);
  const [assistIndex, setAssistIndex] = useState(0);
  const [assistOff, setAssistOff] = useState(false);
  const [fxFocused, setFxFocused] = useState(false);
  const [point, setPoint] = useState<null | { start: number; end: number; rect: Rect }>(null);
  const [tab, setTab] = useState("home");
  const [zoom, setZoom] = useState(1);
  const [backstage, setBackstage] = useState<null | BackstageStart>(null);
  const templateList = useMemo(sheetTemplates, []);
  const [loading, setLoading] = useState(false);
  const [clip, setClip] = useState<null | { block: ClipBlock; tsv: string; cut: boolean }>(null);
  const [menu, setMenu] = useState<null | { x: number; y: number }>(null);
  const [tabMenu, setTabMenu] = useState<null | { x: number; y: number; index: number }>(null);
  const [renaming, setRenaming] = useState<null | { index: number; name: string }>(null);
  const [notesShown, setNotesShown] = useState(false);
  const [pageDialog, setPageDialog] = useState<PageTab | null>(null);
  const [arrowState, setArrows] = useState<{ sheet: number; list: Arrow[] }>({ sheet: 0, list: [] });
  const [showFormulas, setShowFormulas] = useState(false);
  const [ttc, setTtc] = useState<null | { r1: number; r2: number; c: number }>(null);
  const [evalCell, setEvalCell] = useState<null | { r: number; c: number; f: string }>(null);
  const [noteDialog, setNoteDialog] = useState<null | { r: number; c: number }>(null);
  const [linkDialog, setLinkDialog] = useState<null | { r: number; c: number; form: LinkForm; editing: boolean }>(null);
  const [protectDialog, setProtectDialog] = useState<null | "protect" | "unprotect">(null);
  const [find, setFind] = useState<null | { query: string }>(null);
  const [recalc, setRecalc] = useState(0);
  const [printing, setPrinting] = useState(false);
  const grid = useRef<GridHandle>(null);
  const fxInput = useRef<HTMLTextAreaElement>(null);
  const [selectedObject, setSelectedObject] = useState<string | null>(null);
  const [filterPop, setFilterPop] = useState<null | { col: number; x: number; y: number; table?: string }>(null);
  const [condDialog, setCondDialog] = useState<CondKind | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [namesOpen, setNamesOpen] = useState(false);
  const [nameEdit, setNameEdit] = useState<null | { initial: DefinedName | null }>(null);
  const [chartText, setChartText] = useState<null | "title" | "data">(null);
  const [validationOpen, setValidationOpen] = useState(false);
  const [pivot, setPivot] = useState<null | { rect: Rect; chart?: boolean }>(null);
  const [sparkKind, setSparkKind] = useState<null | "line" | "column" | "stacked">(null);
  const [listPop, setListPop] = useState<null | { x: number; y: number; items: string[]; onPick?: (item: string) => void }>(null);
  const [macrosOpen, setMacrosOpen] = useState<null | { id: string | null }>(null);
  const recorder = useRef<{ name: string; rec: SheetRecorder } | null>(null);
  const [recording, setRecording] = useState(false);
  const [a11yOpen, setA11yOpen] = useState(false);
  const [a11yTick, setA11yTick] = useState(0);
  const [altFor, setAltFor] = useState<null | { sheet: number; id: string; alt: string }>(null);
  const [whatIf, setWhatIf] = useState<null | "goal" | "table" | "scenario" | "solver">(null);
  const [whatIfResult, setWhatIfResult] = useState<null | { title: string; message: string; details?: string[]; restore: Book }>(null);
  const [tableDialog, setTableDialog] = useState<null | { mode: "create" | "resize"; style?: string; range: string }>(null);
  const [nameBox, setNameBox] = useState<string | null>(null);
  const [extraDialog, setExtraDialog] = useState<null | "find" | "replace" | "numberFormat" | "consolidate" | "views" | "slicer" | "timeline" | "slicerCaption">(null);
  const [queryDialog, setQueryDialog] = useState<null | { initial: DataQuery | null }>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [shapeEdit, setShapeEdit] = useState<null | { id: string | null; attrs: ShapeAttrs }>(null);
  /** Sheets grouped with the active one (edits apply to all). */
  const [sheetGroup, setSheetGroup] = useState<number[]>([]);

  // Excel-parity commands: format painter, views, manual calculation, watch
  // window and their dialogs.
  const [painterStyle, setPainterStyle] = useState<CellStyle | null>(null);
  const [sheetView, showSheetView] = useState<"normal" | "breaks" | "layout">("normal");
  const setSheetView = (v: typeof sheetView) => fade(() => showSheetView(v));
  const [headings, setHeadings] = useState(true);
  const [formulaBar, setFormulaBar] = useState(true);
  const [watches, setWatches] = useState<Watch[] | null>(null);
  const [xDialog, setXDialog] = useState<null | "rowHeight" | "colWidth" | "moveCopy" | "goTo" | "customSort" | "fillSeries" | "createNames" | "advancedFilter" | "subtotal" | "forecast" | "stats" | "icons" | "wordart" | "signature" | "spelling">(null);
  const gridWrap = useRef<HTMLDivElement>(null);
  // Ctrl + wheel zooms (shell/wheelZoom.ts), within the status bar slider's range.
  useWheelZoom(gridWrap, (steps) => setZoom((z) => stepZoom(z, steps, 0.3, 3)));
  /** Double-click in the page layout view: edit the cell in the normal view. */
  const pendingEdit = useRef(false);
  /** Book of the last calculation (manual calculation keeps it until F9). */
  const calcBook = useRef(book);
  const calcManual = !!book.manualCalc;
  if (!calcManual) calcBook.current = book;

  const si = book.active;
  const sheet = book.sheets[si];
  const tabIds = useRowIds(book.sheets);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const values = useMemo(() => calculate(calcBook.current), [calcBook.current, recalc]);
  const recalcNow = () => {
    calcBook.current = book;
    setRecalc((x) => x + 1);
  };
  const cond = useMemo(() => condFormatting(book, values, book.active), [book, values]);
  const sparks = useMemo(() => sparklines(book, values, book.active), [book, values]);
  const dirty = book !== savedBook;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const sel = selRect(selection);
  const active = selection.anchor;
  /** Applies `f` to the other sheets of a group (Gruppierung). */
  const grouped = (b: Book, f: (x: Book, i: number) => Book) => sheetGroup.filter((i) => i !== b.active && i < b.sheets.length).reduce(f, b);

  const setBook = useCallback((next: Book | ((b: Book) => Book)) => {
    setBookState((cur) => {
      const n = typeof next === "function" ? next(cur) : next;
      if (n === cur) return cur;
      setHistory((h) => ({ past: [...h.past.slice(-99), cur], future: [] }));
      return n;
    });
  }, []);

  const undo = useCallback(() => {
    setHistory((h) => {
      if (!h.past.length) return h;
      const prev = h.past[h.past.length - 1];
      setBookState((cur) => {
        setTimeout(() => setHistory((x) => ({ ...x, future: [cur, ...x.future] })));
        return prev;
      });
      return { ...h, past: h.past.slice(0, -1) };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((h) => {
      if (!h.future.length) return h;
      const next = h.future[0];
      setBookState((cur) => {
        setTimeout(() => setHistory((x) => ({ ...x, past: [...x.past, cur] })));
        return next;
      });
      return { ...h, future: h.future.slice(1) };
    });
  }, []);

  const name = path ? baseName(path) : book.title || "Mappe1";
  useEffect(() => {
    void setWindowTitle(tl("{0}{1}{2} – Ondura Tabellen", dirty ? "• " : "", withoutExt(name), sheetGroup.length > 1 ? ` ${tl("[Gruppe]")}` : ""));
  }, [name, dirty, sheetGroup.length]);
  useEffect(() => splashDone(), []);

  // Range used for operations on whole rows/columns.
  const effective = useCallback(
    (r: Rect): Rect => {
      const used = usedRange(sheet) ?? { r1: 0, c1: 0, r2: 0, c2: 0 };
      return { r1: r.r1, c1: r.c1, r2: r.r2 >= MAX_ROWS - 1 ? Math.max(r.r1, used.r2) : r.r2, c2: r.c2 >= MAX_COLS - 1 ? Math.max(r.c1, used.c2) : r.c2 };
    },
    [sheet],
  );

  const cellValue = (r: number, c: number): Scalar => {
    const cell = sheet.cells.get(key(r, c));
    if (!cell || cell.f || (cell.v === undefined && !cell.e)) return values[si]?.get(key(r, c)) ?? null;
    if (cell.e) return { error: cell.e };
    return cell.v ?? null;
  };
  const activeCell = sheet.cells.get(key(active.r, active.c));
  const activeStyle: CellStyle = book.styles[activeCell?.s ?? 0] ?? {};

  // --------------------------------------------------------------- editing --

  const cellEditText = (r: number, c: number) => {
    const cell = sheet.cells.get(key(r, c));
    if (!cell) return "";
    if (cell.f) return "=" + toDisplayFormula(cell.f);
    return editText(cell.e ? { error: cell.e } : cell.v ?? null, book.styles[cell.s ?? 0]?.numFmt);
  };

  const startEdit = (text: string | null, mode: "enter" | "edit") => {
    if (blocked({ r1: active.r, c1: active.c, r2: active.r, c2: active.c })) return;
    const m = mergeAt(sheet, active.r, active.c);
    const r = m?.r1 ?? active.r;
    const c = m?.c1 ?? active.c;
    const t = text ?? cellEditText(r, c);
    setEditing({ r, c, text: t, mode });
    setCaret(t.length);
    setPoint(null);
  };

  const pointMode = !!editing && editing.text.startsWith("=") && (point !== null || REF_TRIGGER.test(editing.text.slice(0, caret)));

  const commit = (move: [number, number] | null) => {
    if (!editing) return;
    const { r, c } = editing;
    let text = editing.text;
    const cell = sheet.cells.get(key(r, c));
    const style = book.styles[cell?.s ?? 0] ?? {};
    let next: SCell | null;
    if (text.startsWith("=") && text.length > 1) {
      // Close open parentheses.
      const open = (text.match(/\(/g) ?? []).length - (text.match(/\)/g) ?? []).length;
      if (open > 0) text += ")".repeat(open);
      const f = fromDisplayFormula(text.slice(1));
      try {
        parse(f, "en");
      } catch (e) {
        notify(tl("Fehler in der Formel"), errorMessage(e), "error");
        return;
      }
      next = { f, s: cell?.s };
    } else {
      const parsed = style.numFmt === "@" ? { v: text } : parseInput(text);
      let s = cell?.s;
      let b = book;
      if (parsed.numFmt && !style.numFmt) {
        const [styles, idx] = internStyle(book.styles, { ...style, numFmt: parsed.numFmt });
        b = { ...book, styles };
        s = idx;
      }
      if (text.includes("\n") && !style.wrap) {
        const [styles, idx] = internStyle(b.styles, { ...(b.styles[s ?? 0] ?? {}), wrap: true });
        b = { ...b, styles };
        s = idx;
      }
      next = parsed.v === null && !s ? null : { v: parsed.v ?? undefined, s };
      const rule = validationAt(sheet, r, c);
      if (rule && rule.kind !== "none" && !validate(book, values, si, rule, (parsed.v ?? null) as Scalar, r, c)) {
        const msg = rule.error || tl("Der eingegebene Wert ist ungültig. Für diese Zelle sind Einschränkungen für die Dateneingabe festgelegt.");
        if (!rule.errorStyle || rule.errorStyle === "stop") {
          notify(rule.errorTitle || tl("Ungültiger Wert"), msg, "error");
          return;
        }
        notify(rule.errorTitle || (rule.errorStyle === "warning" ? tl("Warnung") : tl("Hinweis")), msg, "warning");
      }
      if (b !== book) {
        setBook(grouped(tableEdit(setCells(b, si, [{ r, c, cell: next }]), si, r, c), (x, i) => setCells(x, i, [{ r, c, cell: next }])));
        recorder.current?.rec.value(sheet.name, r, c, text);
        finishEdit(move);
        return;
      }
    }
    setBook((b) => grouped(tableEdit(setCells(b, si, [{ r, c, cell: next }]), si, r, c), (x, i) => setCells(x, i, [{ r, c, cell: next }])));
    recorder.current?.rec.value(sheet.name, r, c, text);
    finishEdit(move);
  };

  const finishEdit = (move: [number, number] | null) => {
    setEditing(null);
    setPoint(null);
    if (move) enterMove(move[0], move[1]);
    grid.current?.focus();
  };

  const cancel = () => {
    setEditing(null);
    setPoint(null);
    grid.current?.focus();
  };

  const editTextChange = (text: string, pos?: number) => {
    setEditing((e) => {
      if (e && e.text !== text) (setAssistIndex(0), setAssistOff(false));
      return e ? { ...e, text } : e;
    });
    if (pos !== undefined) setCaret(pos);
    // Typing anything after a picked reference ends the pick.
    if (point && pos !== undefined && pos !== point.end) setPoint(null);
  };

  // Formula AutoComplete: ↑/↓ choose, Tab inserts the function, Esc hides it.
  const assistOn = !!editing && editing.text.startsWith("=") && !assistOff;
  const acceptAssist = (en: string) => {
    if (!editing) return;
    const r = acceptSuggestion(editing.text, caret, en);
    setEditing({ ...editing, text: r.text });
    setCaret(r.caret);
    setAssistIndex(0);
  };
  const onAssistKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!assistOn || !editing) return false;
    const n = assistCount(editing.text, caret);
    if (!n) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setAssistIndex((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      return true;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const en = pickIndex(editing.text, caret, assistIndex);
      if (en) acceptAssist(en);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setAssistOff(true);
      return true;
    }
    return false;
  };
  const assist = assistOn && editing ? <FormulaAssist text={editing.text} caret={caret} index={assistIndex} onPick={acceptAssist} /> : null;
  useEffect(() => {
    const el = fxInput.current;
    if (el && fxFocused && el.selectionStart === el.selectionEnd && el.selectionStart !== caret && editing) el.setSelectionRange(caret, caret);
  });

  const onPoint = (rect: Rect, extend: boolean) => {
    if (!editing) return;
    const ref = rect.r1 === rect.r2 && rect.c1 === rect.c2 ? a1(rect.r1, rect.c1) : rangeName(rect);
    const start = point && (extend || point.end === caret) ? point.start : caret;
    const end = point && (extend || point.end === caret) ? point.end : caret;
    const text = editing.text.slice(0, start) + ref + editing.text.slice(end);
    setEditing({ ...editing, text });
    setPoint({ start, end: start + ref.length, rect });
    setCaret(start + ref.length);
  };

  // ------------------------------------------------------------ navigation --

  const dataEdge = (r: number, c: number, dr: number, dc: number) => {
    const filled = (rr: number, cc: number) => {
      const cell = sheet.cells.get(key(rr, cc));
      return !!cell && (cell.v !== undefined || !!cell.f || !!cell.e);
    };
    const used = usedRange(sheet);
    const maxR = Math.max(used?.r2 ?? 0, r);
    const maxC = Math.max(used?.c2 ?? 0, c);
    let rr = r;
    let cc = c;
    const inside = (a: number, b: number) => a >= 0 && b >= 0 && a <= maxR + 1 && b <= maxC + 1;
    if (filled(rr, cc) && inside(rr + dr, cc + dc) && filled(rr + dr, cc + dc)) {
      while (inside(rr + dr, cc + dc) && filled(rr + dr, cc + dc)) {
        rr += dr;
        cc += dc;
      }
      return { r: rr, c: cc };
    }
    rr += dr;
    cc += dc;
    while (inside(rr, cc) && !filled(rr, cc)) {
      rr += dr;
      cc += dc;
    }
    if (!inside(rr, cc)) return { r: dr > 0 ? (dr ? maxR : r) : dr < 0 ? 0 : r, c: dc > 0 ? maxC : dc < 0 ? 0 : c };
    return { r: rr, c: cc };
  };

  // Excel: Enter after a run of Tabs goes to the next row below the cell
  // where the Tab run started.
  const tabStart = useRef<{ r: number; c: number } | null>(null);
  const enterMove = (dr: number, dc: number) => {
    const rect = selRect(selection);
    const single = rect.r1 === rect.r2 && rect.c1 === rect.c2;
    const at = selection.anchor;
    if (single && dc !== 0) {
      if (!tabStart.current || tabStart.current.r !== at.r) tabStart.current = { r: at.r, c: at.c };
    } else if (single && dr === 1 && tabStart.current && tabStart.current.r === at.r) {
      const c = tabStart.current.c;
      tabStart.current = null;
      setSelection(one(Math.min(MAX_ROWS - 1, at.r + 1), c));
      return;
    } else {
      tabStart.current = null;
    }
    moveActive(dr, dc, false, true);
  };

  const moveActive = (dr: number, dc: number, extend: boolean, withinSelection = false) => {
    setSelection((cur) => {
      const rect = selRect(cur);
      if (withinSelection && !extend && (rect.r1 !== rect.r2 || rect.c1 !== rect.c2) && rect.r2 < MAX_ROWS - 1 && rect.c2 < MAX_COLS - 1) {
        // Enter/Tab cycle through the selected range.
        let { r, c } = cur.anchor;
        if (dr) {
          r += dr;
          if (r > rect.r2) (r = rect.r1), (c = c + 1 > rect.c2 ? rect.c1 : c + 1);
          if (r < rect.r1) (r = rect.r2), (c = c - 1 < rect.c1 ? rect.c2 : c - 1);
        } else {
          c += dc;
          if (c > rect.c2) (c = rect.c1), (r = r + 1 > rect.r2 ? rect.r1 : r + 1);
          if (c < rect.c1) (c = rect.c2), (r = r - 1 < rect.r1 ? rect.r2 : r - 1);
        }
        return { anchor: { r, c }, focus: cur.focus };
      }
      const from = extend ? cur.focus : cur.anchor;
      // Skip over merged areas and hidden rows/columns.
      let r = Math.max(0, Math.min(MAX_ROWS - 1, from.r + dr));
      let c = Math.max(0, Math.min(MAX_COLS - 1, from.c + dc));
      while (dr && sheet.hiddenRows.has(r) && r > 0 && r < MAX_ROWS - 1) r += dr;
      while (dc && sheet.hiddenCols.has(c) && c > 0 && c < MAX_COLS - 1) c += dc;
      const m = mergeAt(sheet, from.r, from.c);
      if (m && !extend) {
        if (dr > 0) r = m.r2 + 1;
        if (dc > 0) c = m.c2 + 1;
      }
      const target = mergeAt(sheet, r, c);
      if (target && !extend) return { anchor: { r: target.r1, c: target.c1 }, focus: { r: target.r2, c: target.c2 } };
      return extend ? { anchor: cur.anchor, focus: { r, c } } : one(r, c);
    });
  };

  // -------------------------------------------------------------- commands --

  const applyStyle = (patch: (st: CellStyle) => CellStyle) => {
    if (blockedBy("formatCells")) return;
    if (recorder.current) {
      const before = book.styles[sheet.cells.get(key(sel.r1, sel.c1))?.s ?? 0] ?? {};
      recorder.current.rec.format(sheet.name, effective(sel), formatDiff(before, patch(before)));
    }
    // Every range of a multiple selection gets the format.
    const ranges = selRanges(selection).map(effective);
    const all = (x: Book, i: number) => ranges.reduce((acc, r) => styleRange(acc, i, r, patch), x);
    setBook((b) => grouped(all(b, b.active), all));
  };

  const toggle = (k: "bold" | "italic" | "underline" | "strike" | "wrap") => {
    if (blockedBy("formatCells")) return;
    const on = !activeStyle[k];
    applyStyle((st) => ({ ...st, [k]: on || undefined }));
  };

  const setBorder = (b: BorderPreset) => {
    if (blockedBy("formatCells")) return;
    for (const r of selRanges(selection).map(effective)) setRangeBorder(r, b);
  };
  const setRangeBorder = (r: Rect, b: BorderPreset) => {
    setBook((bk) =>
      styleRange(bk, bk.active, r, (st) => st).sheets === bk.sheets && false
        ? bk
        : (() => {
            let x = bk;
            const edge = (rect: Rect, f: (st: CellStyle) => CellStyle) => (x = styleRange(x, x.active, rect, f));
            switch (b) {
              case "none":
                edge(r, (st) => ({ ...st, borderTop: undefined, borderBottom: undefined, borderLeft: undefined, borderRight: undefined }));
                break;
              case "all":
                edge(r, (st) => ({ ...st, borderTop: "thin", borderBottom: "thin", borderLeft: "thin", borderRight: "thin" }));
                break;
              case "outside":
                edge({ ...r, r2: r.r1 }, (st) => ({ ...st, borderTop: "thin" }));
                edge({ ...r, r1: r.r2 }, (st) => ({ ...st, borderBottom: "thin" }));
                edge({ ...r, c2: r.c1 }, (st) => ({ ...st, borderLeft: "thin" }));
                edge({ ...r, c1: r.c2 }, (st) => ({ ...st, borderRight: "thin" }));
                break;
              case "top":
                edge({ ...r, r2: r.r1 }, (st) => ({ ...st, borderTop: "thin" }));
                break;
              case "bottom":
              case "bottomDouble":
              case "bottomThick":
                edge({ ...r, r1: r.r2 }, (st) => ({ ...st, borderBottom: b === "bottom" ? "thin" : b === "bottomDouble" ? "double" : "thick" }));
                break;
              case "left":
                edge({ ...r, c2: r.c1 }, (st) => ({ ...st, borderLeft: "thin" }));
                break;
              case "right":
                edge({ ...r, c1: r.c2 }, (st) => ({ ...st, borderRight: "thin" }));
                break;
            }
            return x;
          })(),
    );
  };

  const fontSize = (d: 1 | -1 | number) => {
    if (blockedBy("formatCells")) return;
    const cur = (activeStyle.size10 ?? 110) / 10;
    const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
    const next = d === 1 ? SIZES.find((x) => x > cur) ?? cur + 4 : d === -1 ? [...SIZES].reverse().find((x) => x < cur) ?? Math.max(1, cur - 1) : d;
    if (!next || next <= 0) return;
    applyStyle((st) => ({ ...st, size10: Math.round(next * 10) === 110 ? undefined : Math.round(next * 10) }));
  };

  const merge = (mode: "center" | "across" | "merge" | "unmerge") => {
    if (blocked()) return;
    const r = effective(sel);
    setBook((b) =>
      withSheet(b, b.active, (sh) => {
        const others = sh.merges.filter((m) => m.r2 < r.r1 || m.r1 > r.r2 || m.c2 < r.c1 || m.c1 > r.c2);
        if (mode === "unmerge") return { ...sh, merges: others };
        const add: Rect[] = mode === "across" ? Array.from({ length: r.r2 - r.r1 + 1 }, (_, i) => ({ r1: r.r1 + i, r2: r.r1 + i, c1: r.c1, c2: r.c2 })) : [r];
        return { ...sh, merges: [...others, ...add.filter((m) => m.r2 > m.r1 || m.c2 > m.c1)] };
      }),
    );
    if (mode === "center") applyStyle((st) => ({ ...st, hAlign: "center" }));
  };

  const insertAxis = (what: "rows" | "cols" | "sheet") => {
    if (what === "sheet" ? structureBlocked() : what === "rows" ? blockedBy("insertRows") : blocked()) return;
    if (what === "sheet") {
      setBook((b) => {
        let n = b.sheets.length + 1;
        while (b.sheets.some((x) => x.name.toLowerCase() === `tabelle${n}`)) n++;
        return { ...b, sheets: [...b.sheets, newSheet(`Tabelle${n}`)], active: b.sheets.length };
      });
      setSelection(one(0, 0));
      return;
    }
    const r = sel;
    if (what === "rows") setBook((b) => shiftAxis(b, b.active, "row", r.r1, Math.min(1000, r.r2 - r.r1 + 1)));
    else setBook((b) => shiftAxis(b, b.active, "col", r.c1, Math.min(200, r.c2 - r.c1 + 1)));
  };

  const deleteAxis = (what: "rows" | "cols" | "sheet") => {
    if (what === "sheet" ? structureBlocked() : what === "rows" ? blockedBy("deleteRows") : blocked()) return;
    if (what === "sheet") {
      if (book.sheets.length <= 1) return notify(tl("Das letzte Blatt kann nicht gelöscht werden"), undefined, "warning");
      setBook((b) => ({ ...b, sheets: b.sheets.filter((_, i) => i !== b.active), active: Math.max(0, b.active - 1) }));
      return;
    }
    const r = sel;
    if (what === "rows") setBook((b) => shiftAxis(b, b.active, "row", r.r1, -Math.min(MAX_ROWS, r.r2 - r.r1 + 1)));
    else setBook((b) => shiftAxis(b, b.active, "col", r.c1, -Math.min(MAX_COLS, r.c2 - r.c1 + 1)));
    setSelection(one(r.r1, r.c1));
  };

  const autoSum = (fn: string) => {
    if (blocked(effective(sel))) return;
    const r = effective(sel);
    const isNum = (rr: number, cc: number) => typeof cellValue(rr, cc) === "number";
    if (r.r1 === r.r2 && r.c1 === r.c2) {
      // Numbers directly above, otherwise to the left.
      let top = r.r1 - 1;
      while (top >= 0 && isNum(top, r.c1)) top--;
      let range: string | null = top + 1 < r.r1 ? rangeName({ r1: top + 1, c1: r.c1, r2: r.r1 - 1, c2: r.c1 }) : null;
      if (!range) {
        let left = r.c1 - 1;
        while (left >= 0 && isNum(r.r1, left)) left--;
        if (left + 1 < r.c1) range = rangeName({ r1: r.r1, c1: left + 1, r2: r.r1, c2: r.c1 - 1 });
      }
      const text = `=${germanName(fn)}(${range ?? ""}${range ? ")" : ""}`;
      setEditing({ r: r.r1, c: r.c1, text, mode: "edit" });
      setCaret(range ? text.length : text.length);
      return;
    }
    // A sum below each selected column.
    const updates: { r: number; c: number; cell: SCell }[] = [];
    for (let c = r.c1; c <= r.c2; c++) updates.push({ r: r.r2 + 1, c, cell: { f: `${fn}(${rangeName({ r1: r.r1, c1: c, r2: r.r2, c2: c })})` } as SCell });
    setBook((b) => setCells(b, b.active, updates));
  };

  const fill = (dir: "down" | "right") => {
    if (blocked(effective(sel))) return;
    const r = effective(sel);
    if (dir === "down" && r.r2 > r.r1) setBook((b) => fillSeries(b, b.active, { ...r, r2: r.r1 }, { ...r, r1: r.r1 + 1 }, values));
    if (dir === "right" && r.c2 > r.c1) setBook((b) => fillSeries(b, b.active, { ...r, c2: r.c1 }, { ...r, c1: r.c1 + 1 }, values));
  };

  const sort = (asc: boolean) => {
    if (blockedBy("sort")) return;
    let r = effective(sel);
    // A single cell sorts the surrounding data region.
    if (r.r1 === r.r2 && r.c1 === r.c2) {
      const used = usedRange(sheet);
      if (!used) return;
      r = used;
    }
    const first = sheet.cells.get(key(r.r1, active.c));
    const header = typeof first?.v === "string" && r.r2 > r.r1 && typeof cellValue(r.r1 + 1, active.c) !== "string";
    setBook((b) => sortRange(b, b.active, r, active.c, asc, values, header));
  };

  const dedupe = () => {
    if (blocked()) return;
    const r = effective(sel.r1 === sel.r2 ? usedRange(sheet) ?? sel : sel);
    const seen = new Set<string>();
    const keep: number[] = [];
    for (let row = r.r1; row <= r.r2; row++) {
      const k = JSON.stringify(Array.from({ length: r.c2 - r.c1 + 1 }, (_, i) => cellValue(row, r.c1 + i)));
      if (!seen.has(k)) {
        seen.add(k);
        keep.push(row);
      }
    }
    const removed = r.r2 - r.r1 + 1 - keep.length;
    if (!removed) return notify(tl("Keine Duplikate gefunden"));
    const updates: { r: number; c: number; cell: SCell | null }[] = [];
    for (let i = 0; i <= r.r2 - r.r1; i++) {
      for (let c = r.c1; c <= r.c2; c++) {
        const src = keep[i];
        updates.push({ r: r.r1 + i, c, cell: src !== undefined ? sheet.cells.get(key(src, c)) ?? null : null });
      }
    }
    setBook((b) => setCells(b, b.active, updates));
    notify(`${removed} doppelte ${removed === 1 ? tl("Zeile") : tl("Zeilen")} entfernt`);
  };

  const freeze = (mode: "selection" | "row" | "col" | "none") =>
    setBook((b) =>
      withSheet(b, b.active, (sh) => ({
        ...sh,
        freezeRows: mode === "row" ? 1 : mode === "col" || mode === "none" ? 0 : active.r,
        freezeCols: mode === "col" ? 1 : mode === "row" || mode === "none" ? 0 : active.c,
      })),
    );

  const insertFunction = (en: string) => {
    const t = `=${germanName(en)}(`;
    if (editing?.text.startsWith("=")) {
      const text = editing.text.slice(0, caret) + `${germanName(en)}(` + editing.text.slice(caret);
      setEditing({ ...editing, text });
      setCaret(caret + germanName(en).length + 1);
    } else {
      setEditing({ r: active.r, c: active.c, text: t, mode: "edit" });
      setCaret(t.length);
    }
  };

  const insertNow = (time: boolean) => {
    const n = new Date();
    const base = Date.UTC(1899, 11, 30);
    const day = (Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - base) / 86400000;
    const v = time ? (n.getHours() * 3600 + n.getMinutes() * 60) / 86400 : day;
    setBook((b) => {
      const st = b.styles[sheet.cells.get(key(active.r, active.c))?.s ?? 0] ?? {};
      const [styles, idx] = internStyle(b.styles, { ...st, numFmt: time ? "hh:mm" : "dd.mm.yyyy" });
      return setCells({ ...b, styles }, b.active, [{ r: active.r, c: active.c, cell: { v, s: idx } }]);
    });
  };

  const autoFit = (axis: "row" | "col", index: number) => {
    if (axis === "row") {
      setBook((b) => withSheet(b, b.active, (sh) => {
        const rows = new Map(sh.rows);
        rows.delete(index);
        return { ...sh, rows };
      }));
      return;
    }
    const ctx = document.createElement("canvas").getContext("2d")!;
    let w = 20;
    for (const [k, c] of sheet.cells) {
      const p = unkey(k);
      if (p.c !== index) continue;
      const st = book.styles[c.s ?? 0] ?? {};
      ctx.font = `${st.italic ? "italic " : ""}${st.bold ? "700 " : ""}${((st.size10 ?? 110) / 10) * (4 / 3)}px ${st.font ?? tl("Calibri")}, Carlito, sans-serif`;
      const text = formatValue(cellValue(p.r, p.c), st.numFmt).text;
      w = Math.max(w, ctx.measureText(text).width + 10);
    }
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, cols: new Map([...sh.cols, [index, Math.ceil(Math.min(800, w))]]) })));
  };

  // ------------------------------------------------------------- clipboard --

  const tsvOf = (r: Rect) => {
    const lines: string[] = [];
    for (let row = r.r1; row <= r.r2; row++) {
      const cells: string[] = [];
      for (let c = r.c1; c <= r.c2; c++) {
        const cell = sheet.cells.get(key(row, c));
        const t = cell ? formatValue(cellValue(row, c), book.styles[cell.s ?? 0]?.numFmt).text : "";
        cells.push(/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
      }
      lines.push(cells.join("\t"));
    }
    return lines.join("\r\n") + "\r\n";
  };

  const htmlOf = (r: Rect) => {
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    let h = "<table>";
    for (let row = r.r1; row <= r.r2; row++) {
      h += "<tr>";
      for (let c = r.c1; c <= r.c2; c++) {
        const cell = sheet.cells.get(key(row, c));
        const st = book.styles[cell?.s ?? 0] ?? {};
        const t = cell ? formatValue(cellValue(row, c), st.numFmt).text : "";
        const [color, fill] = [cssColor(st.color), cssColor(st.fill)];
        const css = [st.bold && "font-weight:bold", st.italic && "font-style:italic", color && `color:${color}`, fill && `background:${fill}`].filter(Boolean).join(";");
        h += `<td${css ? ` style="${css}"` : ""}>${esc(t)}</td>`;
      }
      h += "</tr>";
    }
    return h + "</table>";
  };

  const copy = (e: React.ClipboardEvent | null, cut: boolean) => {
    if (cut && blocked(effective(sel))) return e?.preventDefault();
    const r = effective(sel);
    if ((r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1) > 2_000_000) return notify(tl("Auswahl zu groß zum Kopieren"), undefined, "warning");
    const tsv = tsvOf(r);
    if (e) {
      e.preventDefault();
      e.clipboardData.setData("text/plain", tsv);
      e.clipboardData.setData("text/html", htmlOf(r));
    } else void writeClipboardText(tsv).catch(() => {});
    setClip({ block: copyBlock(book, si, r), tsv, cut });
  };

  const pasteText = (text: string) => {
    if (clip && text.replace(/\r/g, "") === clip.tsv.replace(/\r/g, "")) {
      const block = clip.block;
      setBook((b) => {
        let x = pasteBlock(b, b.active, sel.r1, sel.c1, block);
        if (clip.cut && block.source.sheet === b.active) {
          const src = block.source.rect;
          // Clear the source except where the paste landed.
          const updates: { r: number; c: number; cell: null }[] = [];
          for (let r = src.r1; r <= src.r2; r++)
            for (let c = src.c1; c <= src.c2; c++) {
              const inDest = r >= sel.r1 && r < sel.r1 + block.rows && c >= sel.c1 && c < sel.c1 + block.cols;
              if (!inDest) updates.push({ r, c, cell: null });
            }
          x = setCells(x, x.active, updates);
        }
        return x;
      });
      setSelection({ anchor: { r: sel.r1, c: sel.c1 }, focus: { r: sel.r1 + block.rows - 1, c: sel.c1 + block.cols - 1 } });
      if (clip.cut) setClip(null);
      return;
    }
    // Plain text: tab separated rows (quotes for embedded tabs/newlines).
    const rows: string[][] = [];
    let row: string[] = [];
    let cur = "";
    let q = false;
    const t = text.replace(/\r\n/g, "\n");
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (q) {
        if (ch === '"' && t[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"' && cur === "") q = true;
      else if (ch === "\t") {
        row.push(cur);
        cur = "";
      } else if (ch === "\n") {
        row.push(cur);
        rows.push(row);
        row = [];
        cur = "";
      } else cur += ch;
    }
    if (cur || row.length) {
      row.push(cur);
      rows.push(row);
    }
    if (!rows.length) return;
    const updates: { r: number; c: number; cell: SCell | null }[] = [];
    let b = book;
    rows.forEach((cells, i) =>
      cells.forEach((v, j) => {
        const r = sel.r1 + i;
        const c = sel.c1 + j;
        const old = sheet.cells.get(key(r, c));
        if (v.startsWith("=")) {
          updates.push({ r, c, cell: { f: fromDisplayFormula(v.slice(1)), s: old?.s } });
          return;
        }
        const p = parseInput(v);
        let s = old?.s;
        if (p.numFmt && !b.styles[s ?? 0]?.numFmt) {
          const [styles, idx] = internStyle(b.styles, { ...(b.styles[s ?? 0] ?? {}), numFmt: p.numFmt });
          b = { ...b, styles };
          s = idx;
        }
        updates.push({ r, c, cell: p.v === null && !s ? null : { v: p.v ?? undefined, s } });
      }),
    );
    setBook(setCells(b, si, updates));
    setSelection({ anchor: { r: sel.r1, c: sel.c1 }, focus: { r: sel.r1 + rows.length - 1, c: sel.c1 + most(rows.map((r) => r.length)) - 1 } });
  };

  const paste = (e: React.ClipboardEvent | null) => {
    if (blocked(effective(sel))) return e?.preventDefault();
    if (e) {
      e.preventDefault();
      pasteText(e.clipboardData.getData("text/plain"));
    } else {
      // Ribbon/menu: the system clipboard (browser API, desktop plugin as fallback), else what was copied here.
      void readClipboardText().then((t) => (t ? pasteText(t) : clip && pasteText(clip.tsv)));
    }
  };

  // ------------------------------------------------------------------ keys --

  const onKey = (e: React.KeyboardEvent): boolean => {
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (!editing && !selectedObject && k === " " && !ctrl && isCheckbox(sheet.checkboxes, active.r, active.c)) {
      toggleCheckbox(active.r, active.c);
      return true;
    }
    if (ctrl && (k === "g" || k === "G") && !editing) {
      setXDialog("goTo");
      return true;
    }
    if (ctrl && k === "1" && !editing) {
      setExtraDialog("numberFormat");
      return true;
    }
    if (selectedObject && !editing) {
      if (k === "Delete" || k === "Backspace") {
        deleteObject();
        return true;
      }
      if (k === "Escape") {
        setSelectedObject(null);
        return true;
      }
      if (k.startsWith("Arrow") && selObject) {
        const step = e.shiftKey ? 10 : 1;
        patchObject(selObject.id, (o) => ({ ...o, anchor: { ...o.anchor, dx: o.anchor.dx + (k === "ArrowRight" ? step : k === "ArrowLeft" ? -step : 0), dy: o.anchor.dy + (k === "ArrowDown" ? step : k === "ArrowUp" ? -step : 0) } }));
        return true;
      }
    }
    if (editing && point !== null || (editing && pointMode && k.startsWith("Arrow"))) {
      // Arrow keys move the picked reference while typing a formula.
      const base = point?.rect ?? { r1: active.r, c1: active.c, r2: active.r, c2: active.c };
      const dr = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0;
      const dc = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
      if (!dr && !dc) return false;
      const r = Math.max(0, (e.shiftKey ? base.r2 : base.r1) + dr);
      const c = Math.max(0, (e.shiftKey ? base.c2 : base.c1) + dc);
      onPoint(e.shiftKey ? { r1: base.r1, c1: base.c1, r2: r, c2: c } : { r1: r, c1: c, r2: r, c2: c }, !!point);
      return true;
    }
    if (editing) return false;
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[k]) {
      const [dr, dc] = arrows[k];
      if (ctrl) {
        const from = e.shiftKey ? selection.focus : selection.anchor;
        const to = dataEdge(from.r, from.c, dr, dc);
        setSelection(e.shiftKey ? { anchor: selection.anchor, focus: to } : one(to.r, to.c));
      } else moveActive(dr, dc, e.shiftKey);
      return true;
    }
    switch (k) {
      case "Enter":
        enterMove(e.shiftKey ? -1 : 1, 0);
        return true;
      case "Tab":
        enterMove(0, e.shiftKey ? -1 : 1);
        return true;
      case "Home":
        setSelection(ctrl ? one(0, 0) : one(active.r, 0));
        return true;
      case "End":
        if (ctrl) {
          const u = usedRange(sheet);
          setSelection(one(u?.r2 ?? 0, u?.c2 ?? 0));
          return true;
        }
        return false;
      case "PageDown":
      case "PageUp": {
        const d = k === "PageDown" ? 25 : -25;
        moveActive(d, 0, e.shiftKey);
        return true;
      }
      case "Delete": {
        const ranges = selRanges(selection).map(effective);
        if (!ranges.some((r) => blocked(r))) setBook((b) => ranges.reduce((x, r) => clearRange(x, x.active, r, "contents"), b));
        return true;
      }
      case "Backspace":
        startEdit("", "enter");
        return true;
      case "F2":
        startEdit(null, "edit");
        return true;
      case "F9":
        recalcNow();
        return true;
      case "Escape":
        setClip(null);
        return true;
    }
    if (ctrl) {
      const lk = k.toLowerCase();
      if (lk === "z") return undo(), true;
      if (lk === "y") return redo(), true;
      if (lk === "b") return toggle("bold"), true;
      if (lk === "i") return toggle("italic"), true;
      if (lk === "u") return toggle("underline"), true;
      if (lk === "a") return setSelection({ anchor: { r: 0, c: 0 }, focus: { r: MAX_ROWS - 1, c: MAX_COLS - 1 } }), true;
      if (lk === "d") return fill("down"), true;
      if (lk === "r") return fill("right"), true;
      if (k === ";" || k === ",") return insertNow(false), true;
      if (k === ":" || (e.shiftKey && k === ".")) return insertNow(true), true;
      if (k === " ") return setSelection({ anchor: { r: 0, c: sel.c1 }, focus: { r: MAX_ROWS - 1, c: sel.c2 } }), true;
      if (k === "+") return insertAxis(sel.c1 === 0 && sel.c2 >= MAX_COLS - 1 ? "rows" : "cols"), true;
      if (k === "-") return deleteAxis(sel.c1 === 0 && sel.c2 >= MAX_COLS - 1 ? "rows" : "cols"), true;
    }
    if (e.shiftKey && k === " ") {
      setSelection({ anchor: { r: sel.r1, c: 0 }, focus: { r: sel.r2, c: MAX_COLS - 1 } });
      return true;
    }
    return false;
  };

  // ------------------------------------------------------------------ files --

  const load = useCallback(
    async (p: string) => {
      setLoading(true);
      try {
        const { loaded: r, password: pw } = await openProtected<Loaded>("sheets_open", p);
        setPassword(pw);
        const b = fromRust(r.workbook);
        setBookState(b);
        setSavedBook(b);
        setHistory({ past: [], future: [] });
        setSelection(one(0, 0));
        setPath(p);
        setWarnings(r.warnings);
        addRecent("sheets", p);
        if (r.warnings.length) notify(tl("Nicht alles konnte übernommen werden"), tl("Details unter Datei › Informationen."), "warning");
      } catch (e) {
        notify(tl("Öffnen fehlgeschlagen"), errorMessage(e), "error");
      } finally {
        setLoading(false);
      }
    },
    [notify],
  );

  /** A new, unsaved workbook from a template. */
  const startFrom = useCallback((b: Book) => {
    setBookState(b);
    setSavedBook(b);
    setHistory({ past: [], future: [] });
    setSelection(one(0, 0));
  }, []);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const f = initialFile();
    if (f) void load(f);
    else {
      // "Neu" from another window starts right away; otherwise the start page.
      const tpl = takeTemplate("sheets");
      const b = tpl ? buildSheetTemplate(tpl) : null;
      if (b) startFrom(b);
      else if (!tpl) setBackstage("home");
    }
  }, [load, startFrom]);

  const saveTo = useCallback(
    async (target: string, quiet = false) => {
      const lost = await officeInvoke<string[]>("sheets_save", { path: target, password, workbook: toRust(book, values) });
      setPath(target);
      setSavedBook(book);
      addRecent("sheets", target);
      void announceMentions(target, book).then((missing) => missing.length && notify(tl("Erwähnt, kann die Datei aber nicht öffnen"), missing.join(", "), "warning"));
      const warn = lossMessage(lost);
      if (warn) notify(tl("Gespeichert: {0}", baseName(target)), warn, "warning");
      else if (!quiet) notify(tl("Gespeichert"), baseName(target), "success");
    },
    [book, values, notify, password],
  );

  useAutoRecover("sheets", dirty, () => ({ name, path, data: toRust(book, values) }));
  const restore = (snap: Snapshot<Parameters<typeof fromRust>[0]>) => {
    const b = fromRust(snap.data);
    setBookState(b);
    setHistory({ past: [], future: [] });
    setSelection(one(0, 0));
    setPath(snap.path);
    notify(tl("Arbeitsmappe wiederhergestellt"), tl("Speichern Sie sie, um die Änderungen zu behalten."), "info");
  };

  const saveAs = useCallback(async (): Promise<boolean> => {
    if (!isTauri) {
      notify(tl("Speichern"), tl("Im Browser-Vorschaumodus nicht verfügbar."));
      return false;
    }
    const target = await pickSavePath("sheets", withoutExt(name), path ? extOf(path) : undefined);
    if (!target) return false;
    try {
      await saveTo(target);
      return true;
    } catch (e) {
      notify(tl("Speichern fehlgeschlagen"), errorMessage(e), "error");
      return false;
    }
  }, [name, notify, saveTo, path]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!path) return saveAs();
    try {
      await saveTo(path);
      return true;
    } catch (e) {
      notify(tl("Speichern fehlgeschlagen"), errorMessage(e), "error");
      return false;
    }
  }, [path, saveAs, saveTo, notify]);
  // AutoSave for documents in OneDrive/SharePoint.
  const autoSave = useCloudAutoSave(
    path,
    dirty,
    useCallback(async () => {
      if (!path) return false;
      try {
        await saveTo(path, true);
        return true;
      } catch {
        return false;
      }
    }, [path, saveTo]),
  );

  const open = useCallback(
    async (target?: string) => {
      const p = target ?? (await pickOpenPath("sheets"));
      if (!p) return;
      setBackstage(null);
      if (!path && !dirtyRef.current) await load(p);
      else await openDocumentWindow("sheets", p);
    },
    [load, path],
  );

  useEffect(() => guardClose(() => dirtyRef.current, () => unsaved.ask(withoutExt(name)), save), [name, save, unsaved]);

  /** Lays out the active sheet for printing (its page setup) and runs `job`. */
  const runPrint = (job: PrintJob) =>
    new Promise<void>((resolve, reject) => {
      // The active sheet with its page setup (Excel prints the active sheet).
      const pg = pageOf(sheet);
      const [pw, ph] = paperMm(pg);
      const { pages, cut } = sheetPages(sheet);
      if (cut) notify(tl("Es werden nur die ersten {0} Seiten gedruckt.", pages.length), undefined, "warning");
      const style = document.createElement("style");
      style.textContent = pageCss(pg, { sheet: sheet.name, file: name, now: new Date() });
      document.head.appendChild(style);
      setPrinting(true);
      setTimeout(async () => {
        try {
          await runPrintJob(job, pw, ph, [pg.marginTop * 10, pg.marginRight * 10, pg.marginBottom * 10, pg.marginLeft * 10]);
          resolve();
        } catch (e) {
          reject(e);
        }
        style.remove();
        setPrinting(false);
      }, 150);
    });
  /** Print view in the backstage (Strg+P). */
  const print = () => setBackstage("print");

  const exportPdf = async () => {
    const target = await pickPdfPath(withoutExt(name));
    if (!target) return;
    try {
      await runPrint({ kind: "pdf", path: target });
      notify(tl("Als PDF exportiert"), baseName(target));
    } catch (e) {
      notify(tl("PDF-Export fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  useEffect(() => {
    const onKeyWin = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        void (e.shiftKey ? saveAs() : save());
      } else if (k === "o") {
        e.preventDefault();
        void open();
      } else if (k === "n") {
        e.preventDefault();
        void openTemplateWindow("sheets", "blank");
      } else if (k === "p") {
        e.preventDefault();
        print();
      } else if (k === "f") {
        e.preventDefault();
        setFind({ query: "" });
      } else if (k === "h") {
        e.preventDefault();
        setExtraDialog("replace");
      } else if ((e.key === "#" || e.key === "`" || e.code === "Backslash" || e.code === "Backquote") && !editing) {
        e.preventDefault();
        setShowFormulas((x) => !x);
      } else if (k === "e" && !editing) {
        e.preventDefault();
        runFlashFill();
      } else if (k === "k" && !editing) {
        e.preventDefault();
        openLinkDialog();
      } else if ((k === "t" || k === "l") && !editing) {
        // Ctrl+T / Ctrl+L: create a table.
        e.preventDefault();
        openTableDialog();
      }
    };
    window.addEventListener("keydown", onKeyWin);
    return () => window.removeEventListener("keydown", onKeyWin);
  });

  const findNext = (query: string, dir: 1 | -1 = 1) => {
    if (!query) return;
    const q = query.toLowerCase();
    const hits: number[] = [];
    for (const [k, c] of sheet.cells) {
      const p = unkey(k);
      const text = formatValue(cellValue(p.r, p.c), book.styles[c.s ?? 0]?.numFmt).text.toLowerCase();
      if (text.includes(q) || (c.f && toDisplayFormula(c.f).toLowerCase().includes(q))) hits.push(k);
    }
    if (!hits.length) return notify(tl("„{0}“ wurde nicht gefunden", query));
    hits.sort((a, b) => {
      const A = unkey(a);
      const B = unkey(b);
      return A.r - B.r || A.c - B.c;
    });
    const cur = key(active.r, active.c);
    const next = dir > 0 ? hits.find((h) => h > cur) ?? hits[0] : [...hits].reverse().find((h) => h < cur) ?? hits[hits.length - 1];
    const p = unkey(next);
    setSelection(one(p.r, p.c));
  };


  // ------------------------------------------------------------ extras --

  const userName = (() => {
    try {
      return localStorage.getItem("ondura.userName") ?? "";
    } catch {
      return "";
    }
  })().trim() || book.author || tl("Ich");

  const toggleCheckbox = (r: number, c: number) => {
    if (blocked({ r1: r, c1: c, r2: r, c2: c })) return;
    const v = cellValue(r, c);
    const cell = sheet.cells.get(key(r, c));
    if (cell?.f) return;
    setBook((b) => setCells(b, b.active, [{ r, c, cell: { ...(cell ?? {}), v: v !== true } }]));
  };

  const toggleCheckboxes = () => {
    const r = effective(sel);
    if (blocked(r)) return;
    const boxes = sheet.checkboxes ?? [];
    const inside = (x: Rect) => !(x.r2 < r.r1 || x.r1 > r.r2 || x.c2 < r.c1 || x.c1 > r.c2);
    if (boxes.some(inside)) return setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, checkboxes: (sh.checkboxes ?? []).filter((x) => !inside(x)) })));
    // New checkboxes start unchecked; existing values become TRUE/FALSE.
    const updates: { r: number; c: number; cell: SCell }[] = [];
    for (let rr = r.r1; rr <= Math.min(r.r2, r.r1 + 5000); rr++)
      for (let cc = r.c1; cc <= r.c2; cc++) {
        const cell = sheet.cells.get(key(rr, cc));
        if (cell?.f) continue;
        const v = cell?.v;
        updates.push({ r: rr, c: cc, cell: { ...(cell ?? {}), v: v === true || v === 1 || (typeof v === "string" && /^(wahr|true|x|ja|yes)$/i.test(v)) } });
      }
    setBook((b) => withSheet(setCells(b, b.active, updates), b.active, (sh) => ({ ...sh, checkboxes: [...(sh.checkboxes ?? []), r] })));
  };

  const insertShape = (kind: string) => {
    if (blocked()) return;
    const id = newObjectId();
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: [...sh.objects, { id, type: "shape", anchor: { col: sel.c1, row: sel.r1, dx: 8, dy: 4, w: kind === "line" ? 160 : 140, h: kind === "line" ? 4 : kind === "ellipse" || kind === "star5" ? 120 : 90 }, shape: { kind, fill: kind === "line" ? null : "#4472c4", line: "#2f528f", text: "" } }] })));
    setSelectedObject(id);
  };
  const mmPx = (mm: number) => Math.round((mm * 96) / 25.4);
  const pxMm = (px: number) => Math.round(((px * 25.4) / 96) * 10) / 10;
  const applyShape = (a: ShapeAttrs) => {
    const shape = { kind: a.kind, fill: a.fill, line: a.line, text: a.text };
    const edit = shapeEdit;
    if (!edit) return;
    if (edit.id) patchObject(edit.id, (o) => ({ ...o, shape: { ...shape, ...(o.shape?.style ? { style: o.shape.style } : {}) }, anchor: { ...o.anchor, w: mmPx(a.widthMm), h: mmPx(a.heightMm) } }));
    else {
      const id = newObjectId();
      setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: [...sh.objects, { id, type: "shape", anchor: { col: sel.c1, row: sel.r1, dx: 8, dy: 4, w: mmPx(a.widthMm), h: mmPx(a.heightMm) }, shape }] })));
      setSelectedObject(id);
    }
  };

  const insertSlicers = (table: string, columns: string[], timeline: boolean) => {
    const t = table ? sheet.tables.find((x) => x.name === table) : sheet.autoFilter ? { range: sheet.autoFilter.range } : undefined;
    if (!t) return;
    const ids: string[] = [];
    setBook((b) => {
      let x = withSheet(b, b.active, (sh) => ({ ...sh, tables: sh.tables.map((tt) => (tt.name === table ? { ...tt, filter: true } : tt)) }));
      x = withSheet(x, x.active, (sh) => ({
        ...sh,
        objects: [
          ...sh.objects,
          ...columns.map((column, i) => {
            const id = newObjectId();
            ids.push(id);
            return { id, type: "slicer" as const, anchor: { col: t.range.c2 + 2 + (timeline ? 0 : i * 3), row: t.range.r1 + (timeline ? 0 : i), dx: 0, dy: 0, w: timeline ? 420 : 180, h: timeline ? 110 : 220 }, slicer: { table, column, timeline } };
          }),
        ],
      }));
      return x;
    });
    setTimeout(() => ids[0] && setSelectedObject(ids[0]));
  };

  const slicerPick = (sl: NonNullable<SheetObject["slicer"]>, texts: string[] | null) => {
    setBook((b) => {
      const sh = b.sheets[b.active];
      if (!sl.table) {
        const af = sh.autoFilter;
        if (!af) return b;
        let col = -1;
        for (let c = af.range.c1; c <= af.range.c2; c++) if (displayText(b, values, b.active, af.range.r1, c) === sl.column) col = c - af.range.c1;
        if (col < 0) return b;
        const others = af.columns.filter((f) => f.col !== col);
        const columns = texts ? [...others, { col, values: texts }] : others;
        return applyFilter(withSheet(b, b.active, (s2) => ({ ...s2, autoFilter: { ...af, columns } })), b.active, values);
      }
      const t = sh.tables.find((x) => x.name === sl.table);
      if (!t) return b;
      const col = t.columns.findIndex((c) => c.name === sl.column);
      if (col < 0) return b;
      const others = (t.filterColumns ?? []).filter((f) => f.col !== col);
      const filterColumns = texts ? [...others, { col, values: texts }] : others;
      return applyFilter(withSheet(b, b.active, (s2) => ({ ...s2, tables: s2.tables.map((x) => (x.name === sl.table ? { ...x, filter: true, filterColumns } : x)) })), b.active, values);
    });
  };

  // Find & replace across cells (and sheets).
  const findOpts = (o: FindOptions) => findCells(book, si, o, (s2, r, c) => displayText(book, values, s2, r, c), toDisplayFormula);
  const goToHit = (h: { sheet: number; r: number; c: number }) => {
    if (h.sheet !== si) setBookState((b) => ({ ...b, active: h.sheet }));
    setSelection(one(h.r, h.c));
  };
  const findWith = (o: FindOptions, dir: 1 | -1) => {
    const hits = findOpts(o);
    if (!hits.length) return notify(tl("„{0}“ wurde nicht gefunden", o.query));
    const cur = { sheet: si, r: active.r, c: active.c };
    const cmp = (a: typeof cur, b: typeof cur) => a.sheet - b.sheet || a.r - b.r || a.c - b.c;
    const next = dir > 0 ? hits.find((h) => cmp(h, cur) > 0) ?? hits[0] : [...hits].reverse().find((h) => cmp(h, cur) < 0) ?? hits[hits.length - 1];
    goToHit(next);
  };
  const replacedCell = (b: Book, s2: number, r: number, c: number, o: FindOptions): SCell | null | undefined => {
    const cell = b.sheets[s2].cells.get(key(r, c));
    if (!cell) return undefined;
    if (cell.f && o.inFormulas) {
      const f = fromDisplayFormula(replaceIn(toDisplayFormula(cell.f), o).replace(/^=/, ""));
      try {
        parse(f, "en");
      } catch {
        return undefined;
      }
      return { ...cell, f };
    }
    if (cell.f) return undefined;
    const text = replaceIn(displayText(b, values, s2, r, c), o);
    const parsed = parseInput(text);
    return parsed.v === null ? (cell.s ? { s: cell.s } : null) : { ...cell, v: parsed.v };
  };
  const replaceOne = (o: FindOptions) => {
    const hits = findOpts(o);
    const here = hits.find((h) => h.sheet === si && h.r === active.r && h.c === active.c);
    if (here) {
      const next = replacedCell(book, si, here.r, here.c, o);
      if (next !== undefined && !blocked({ r1: here.r, c1: here.c, r2: here.r, c2: here.c })) setBook((b) => setCells(b, si, [{ r: here.r, c: here.c, cell: next }]));
    }
    findWith(o, 1);
  };
  const replaceAll = (o: FindOptions) => {
    const hits = findOpts(o);
    let n = 0;
    setBook((b) => {
      let x = b;
      const bySheet = new Map<number, { r: number; c: number; cell: SCell | null }[]>();
      for (const h of hits) {
        if (x.sheets[h.sheet].protection) continue;
        const next = replacedCell(x, h.sheet, h.r, h.c, o);
        if (next === undefined) continue;
        n++;
        if (!bySheet.has(h.sheet)) bySheet.set(h.sheet, []);
        bySheet.get(h.sheet)!.push({ r: h.r, c: h.c, cell: next });
      }
      for (const [s2, ups] of bySheet) x = setCells(x, s2, ups);
      return x;
    });
    setTimeout(() => notify(tl("Ersetzen"), n === 1 ? tl("1 Ersetzung vorgenommen.") : tl("{0} Ersetzungen vorgenommen.", n), n ? "success" : "info"));
  };

  // Consolidation into the active cell.
  const runConsolidate = (refs: string[], fn: Parameters<typeof consolidate>[4], top: boolean, left: boolean) => {
    const out = consolidate(book, values, si, refs, fn, top, left);
    if (!out) {
      notify(tl("Konsolidieren"), tl("Ein Verweis ist ungültig."), "warning");
      return false;
    }
    const ups = out.flatMap((row, i) => row.map((v, j) => ({ r: active.r + i, c: active.c + j, cell: v === null || v === "" ? null : { v } })));
    if (blocked({ r1: active.r, c1: active.c, r2: active.r + out.length - 1, c2: active.c + (out[0]?.length ?? 1) - 1 })) return false;
    setBook((b) => setCells(b, si, ups));
    return true;
  };

  // Sheet views.
  const currentView = (name: string): SheetView => ({
    name,
    hiddenRows: [...sheet.hiddenRows],
    hiddenCols: [...sheet.hiddenCols],
    autoFilter: sheet.autoFilter ? { range: sheet.autoFilter.range, columns: sheet.autoFilter.columns } : undefined,
    tableFilters: sheet.tables.map((t) => ({ table: t.name, columns: t.filterColumns ?? [] })),
  });
  const saveView = (name: string) =>
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, views: [...(sh.views ?? []).filter((v) => v.name !== name), currentView(name)] })));
  const activateView = (v: SheetView | null) => {
    const std = tl("Standard");
    setBook((b) =>
      withSheet(b, b.active, (sh) => {
        let views = sh.views ?? [];
        // The state before the first switch becomes the default view.
        if (!views.some((x) => x.name === std)) views = [currentView(std), ...views];
        const target = v ?? views.find((x) => x.name === std)!;
        return {
          ...sh,
          views,
          hiddenRows: new Set(target.hiddenRows),
          hiddenCols: new Set(target.hiddenCols),
          autoFilter: sh.autoFilter && target.autoFilter ? { ...sh.autoFilter, columns: target.autoFilter.columns } : sh.autoFilter,
          tables: sh.tables.map((t) => ({ ...t, filterColumns: target.tableFilters.find((f) => f.table === t.name)?.columns ?? [] })),
        };
      }),
    );
  };

  // Data queries.
  const loadQuery = (q: DataQuery, data: QueryTable) => {
    setBook((b) => {
      const rows = data.length;
      const cols = most(data.map((r) => r.length), 0);
      let x = b;
      let target = q.target;
      let ti = target ? x.sheets.findIndex((s2) => s2.name === target!.sheet) : -1;
      if (ti < 0) {
        let n = q.name.replace(/[\\/?*[\]:]/g, "").slice(0, 31) || tl("Abfrage");
        let k = 2;
        while (x.sheets.some((s2) => s2.name.toLowerCase() === n.toLowerCase())) n = `${q.name.slice(0, 28)} ${k++}`;
        x = { ...x, sheets: [...x.sheets, newSheet(n)], active: x.sheets.length };
        ti = x.sheets.length - 1;
        target = { sheet: n, r: 0, c: 0, rows: 0, cols: 0 };
      }
      const t0 = target!;
      // Clear the previous result, then write the new one.
      if (t0.rows && t0.cols) x = clearRange(x, ti, { r1: t0.r, c1: t0.c, r2: t0.r + t0.rows - 1, c2: t0.c + t0.cols - 1 }, "contents");
      const ups: { r: number; c: number; cell: SCell | null }[] = [];
      data.forEach((row, i) => row.forEach((v, j) => v !== null && v !== "" && ups.push({ r: t0.r + i, c: t0.c + j, cell: { v } })));
      x = setCells(x, ti, ups);
      // Loaded data becomes a table.
      const rect = { r1: t0.r, c1: t0.c, r2: t0.r + Math.max(1, rows) - 1, c2: t0.c + Math.max(1, cols) - 1 };
      const existing = x.sheets[ti].tables.find((t) => t.range.r1 === t0.r && t.range.c1 === t0.c);
      if (existing) x = withSheet(x, ti, (sh) => ({ ...sh, tables: sh.tables.map((t) => (t === existing ? { ...t, range: rect, columns: (data[0] ?? []).map((h, i) => ({ ...(t.columns[i] ?? {}), name: String(h ?? tl("Spalte{0}", i + 1)) })) } : t)) }));
      else if (rows > 1) {
        const made = createTable(x, ti, rect, true, "TableStyleMedium2");
        if (typeof made !== "string") x = made.book;
      }
      const stored: DataQuery = { ...q, target: { ...t0, rows, cols }, refreshed: new Date().toISOString() };
      return { ...x, queries: [...(x.queries ?? []).filter((y) => y.name !== q.name), stored] };
    });
  };
  const refreshAll = async () => {
    let queries = book.queries ?? [];
    const unknown = queries.filter((q) => !knownSource(q));
    if (unknown.length) {
      const sources = [...new Set(unknown.map((q) => q.source))];
      const list = (
        <>
          {tl("Diese Arbeitsmappe holt Daten von den folgenden Stellen. Laden Sie sie nur, wenn Sie der Arbeitsmappe vertrauen.")}
          <ul style={{ margin: "12px 0 0", paddingLeft: 20, maxHeight: 200, overflowY: "auto", overflowWrap: "anywhere" }}>
            {sources.slice(0, 50).map((x) => (
              <li key={x}>{x.slice(0, 300)}</li>
            ))}
            {sources.length > 50 && <li>+{sources.length - 50}</li>}
          </ul>
        </>
      );
      if (await askConfirm(tl("Daten aus anderen Quellen laden?"), list, tl("Daten laden"))) allowSources(unknown);
      else queries = queries.filter((q) => !unknown.includes(q));
    }
    let ok = 0;
    for (const q of queries) {
      try {
        loadQuery(q, await runQuery(q));
        ok++;
      } catch (e) {
        notify(tl("Aktualisieren fehlgeschlagen: {0}", q.name), errorMessage(e), "error");
      }
    }
    if (ok) notify(tl("Daten aktualisiert"), ok === 1 ? tl("1 Abfrage aktualisiert.") : tl("{0} Abfragen aktualisiert.", ok), "success");
  };

  // ------------------------------------------------- Excel ribbon parity --

  /** Inhalte einfügen from the internal clipboard. */
  const pasteMode = (mode: PasteMode) => {
    if (!clip) return notify(tl("Inhalte einfügen"), tl("Kopieren Sie zuerst Zellen in Ondura Tabellen."), "info");
    if (blocked(effective(sel))) return;
    const block = clip.block;
    setBook((b) => pasteSpecial(b, b.active, sel.r1, sel.c1, block, mode, (sheetIx, r, c) => values[sheetIx]?.get(key(r, c)) ?? b.sheets[sheetIx]?.cells.get(key(r, c))?.v ?? null));
    const [rows, cols] = mode === "transpose" ? [block.cols, block.rows] : [block.rows, block.cols];
    if (mode !== "columnWidths") setSelection({ anchor: { r: sel.r1, c: sel.c1 }, focus: { r: sel.r1 + rows - 1, c: sel.c1 + cols - 1 } });
  };

  /** Selects the cells of a kind (bounding range; the count is reported). */
  const selectSpecial = (kind: SpecialKind) => {
    const hits = specialCells(sheet, values[si], kind);
    if (!hits.length) return notify(tl("Inhalte auswählen"), tl("Es wurden keine Zellen gefunden."), "info");
    const ranges = cellsToRanges(hits);
    const first = ranges[0];
    setSelection({ anchor: { r: first.r1, c: first.c1 }, focus: { r: first.r2, c: first.c2 }, extra: ranges.slice(1) });
    grid.current?.scrollTo(first.r1, first.c1);
  };

  /** Types text into the active cell (symbols, names). */
  const typeIn = (text: string, formula = false) => {
    if (editing) {
      setEditing({ ...editing, text: editing.text + text });
      setCaret(editing.text.length + text.length);
      return;
    }
    const base = formula ? "=" : cellEditText(active.r, active.c);
    startEdit(base + text, "edit");
  };

  /** Data region for list commands: the selection or the region around it. */
  const listRect = () => {
    const r0 = effective(sel);
    return r0.r1 === r0.r2 && r0.c1 === r0.c2 ? currentRegion(sheet, r0.r1, r0.c1) : r0;
  };
  const headersOf = (rect: Rect) => Array.from({ length: rect.c2 - rect.c1 + 1 }, (_, i) => displayText(book, values, si, rect.r1, rect.c1 + i));

  const addPicture = (src: string, w: number, h: number, name: string) => {
    if (blocked()) return;
    const id = newObjectId();
    const at = sel;
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: [...sh.objects, { id, type: "image", name, src, anchor: { col: at.c1, row: at.r1, dx: 4, dy: 4, w, h } }] })));
    setSelectedObject(id);
  };

  /** A text box without fill and outline whose text has its own format. */
  const addTextShape = (text: string, style: ShapeTextStyle, w: number, h: number) => {
    if (blocked()) return;
    const id = newObjectId();
    const at = sel;
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: [...sh.objects, { id, type: "shape", anchor: { col: at.c1, row: at.r1, dx: 4, dy: 4, w, h }, shape: { kind: "textBox", fill: null, line: null, text, style } }] })));
    setSelectedObject(id);
  };

  const fillFrom = (dir: "up" | "left") => {
    const r = effective(sel);
    if (blocked(r)) return;
    setBook((b) => {
      let x = b;
      if (dir === "up") {
        const block = copyBlock(x, x.active, { ...r, r1: r.r2 });
        for (let row = r.r1; row < r.r2; row++) x = pasteBlock(x, x.active, row, r.c1, block);
      } else {
        const block = copyBlock(x, x.active, { ...r, c1: r.c2 });
        for (let col = r.c1; col < r.c2; col++) x = pasteBlock(x, x.active, r.r1, col, block);
      }
      return x;
    });
  };

  const orderObject = (d: 1 | -1) => {
    if (!selectedObject) return;
    setBook((b) =>
      withSheet(b, b.active, (sh) => {
        const i = sh.objects.findIndex((o) => o.id === selectedObject);
        const j = i + d;
        if (i < 0 || j < 0 || j >= sh.objects.length) return sh;
        const objects = [...sh.objects];
        [objects[i], objects[j]] = [objects[j], objects[i]];
        return { ...sh, objects };
      }),
    );
  };

  const zoomToSelection = () => {
    const r = effective(sel);
    const el = gridWrap.current;
    if (!el) return;
    let w = 0;
    let h = 0;
    for (let c = r.c1; c <= Math.min(r.c2, r.c1 + 500); c++) w += sheet.hiddenCols.has(c) ? 0 : (sheet.cols.get(c) ?? DEFAULT_COL);
    for (let row = r.r1; row <= Math.min(r.r2, r.r1 + 5000); row++) h += sheet.hiddenRows.has(row) ? 0 : (sheet.rows.get(row) ?? DEFAULT_ROW);
    const z = Math.max(0.1, Math.min(4, (el.clientWidth - 70) / Math.max(1, w), (el.clientHeight - 50) / Math.max(1, h)));
    setZoom(Math.round(z * 100) / 100);
    requestAnimationFrame(() => grid.current?.scrollTo(r.r1, r.c1));
  };

  /** Commands without arguments added for Excel parity; true when handled. */
  const moreAction = (a: SheetExtra): boolean => {
    const r = effective(sel);
    const rowsOf = () => Array.from({ length: Math.min(10000, r.r2 - r.r1 + 1) }, (_, i) => r.r1 + i);
    const colsOf = () => Array.from({ length: Math.min(1000, r.c2 - r.c1 + 1) }, (_, i) => r.c1 + i);
    switch (a) {
      case "painter":
        setPainterStyle((x) => (x ? null : { ...activeStyle }));
        return true;
      case "rowHeight":
      case "colWidth":
      case "moveCopySheet":
      case "goTo":
      case "customSort":
      case "fillSeries":
      case "createNames":
      case "advancedFilter":
      case "subtotal":
      case "stats":
      case "icons":
      case "wordart":
      case "signature":
      case "spelling":
        setXDialog(a === "moveCopySheet" ? "moveCopy" : a);
        return true;
      case "forecastSheet":
        setXDialog("forecast");
        return true;
      case "autofitRows":
        rowsOf().forEach((x) => autoFit("row", x));
        return true;
      case "autofitCols":
        colsOf().forEach((x) => autoFit("col", x));
        return true;
      case "defaultWidth":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, cols: new Map([...sh.cols].filter(([c]) => c < r.c1 || c > r.c2)) })));
        return true;
      case "hideRows":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, hiddenRows: new Set([...sh.hiddenRows, ...rowsOf()]) })));
        return true;
      case "hideCols":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, hiddenCols: new Set([...sh.hiddenCols, ...colsOf()]) })));
        return true;
      case "unhideRows":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, hiddenRows: new Set([...sh.hiddenRows].filter((x) => x < r.r1 - 1 || x > r.r2 + 1)) })));
        return true;
      case "unhideCols":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, hiddenCols: new Set([...sh.hiddenCols].filter((x) => x < r.c1 - 1 || x > r.c2 + 1)) })));
        return true;
      case "hideSheet":
        setSheetHidden(si, true);
        return true;
      case "renameSheet":
        if (!book.protectStructure) setRenaming({ index: si, name: sheet.name });
        return true;
      case "clearNotes":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, notes: sh.notes.filter((n) => n.r < r.r1 || n.r > r.r2 || n.c < r.c1 || n.c > r.c2) })));
        return true;
      case "clearLinks":
        setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, links: sh.links.filter((l) => l.r < r.r1 || l.r > r.r2 || l.c < r.c1 || l.c > r.c2) })));
        return true;
      case "fillUp":
        fillFrom("up");
        return true;
      case "fillLeft":
        fillFrom("left");
        return true;
      case "screenshot":
        void captureScreen()
          .then((shot) => {
            if (!shot) return notify(tl("Screenshot"), tl("Bildschirmaufnahmen werden hier nicht unterstützt."), "info");
            const scale = Math.min(1, 640 / shot.width);
            addPicture(shot.src, Math.round(shot.width * scale), Math.round(shot.height * scale), tl("Screenshot"));
          })
          .catch(() => {});
        return true;
      case "watch":
        setWatches((w) => (w ? null : []));
        return true;
      case "calcManual":
        setBook((b) => ({ ...b, manualCalc: true }));
        return true;
      case "calcAuto":
        setBook((b) => ({ ...b, manualCalc: false }));
        recalcNow();
        return true;
      case "calcSheet":
        recalcNow();
        return true;
      case "headings":
        setHeadings((v) => !v);
        return true;
      case "formulaBar":
        setFormulaBar((v) => !v);
        return true;
      case "zoomSelection":
        zoomToSelection();
        return true;
      case "bringForward":
        orderObject(1);
        return true;
      case "sendBackward":
        orderObject(-1);
        return true;
    }
    return false;
  };

  // Format painter: the next selection made with the mouse gets the style.
  const painterSel = useRef(sel);
  painterSel.current = sel;
  useEffect(() => {
    if (!painterStyle) return;
    const up = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.(".nx-grid-view, .nx-grid")) return;
      const target = painterSel.current;
      setBook((b) => styleRange(b, b.active, target, () => ({ ...painterStyle })));
      setPainterStyle(null);
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, [painterStyle, setBook]);

  useEffect(() => {
    if (!pendingEdit.current || sheetView !== "normal") return;
    pendingEdit.current = false;
    startEdit(null, "edit");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetView, selection]);

  // Umbruchvorschau: page breaks of the printed pages.
  const pageBreaks = useMemo(() => {
    if (sheetView !== "breaks") return null;
    const { pages } = sheetPages(sheet);
    if (!pages.length) return null;
    const rows = [...new Set(pages.map((p) => p.rows[0]))].filter((x) => x !== undefined).sort((a, b) => a - b).slice(1);
    const cols = [...new Set(pages.map((p) => p.cols[0]))].filter((x) => x !== undefined).sort((a, b) => a - b).slice(1);
    const allRows = pages.flatMap((p) => p.rows);
    const allCols = pages.flatMap((p) => p.cols);
    return { rows, cols, area: { r1: least(allRows), r2: most(allRows), c1: least(allCols), c2: most(allCols) } };
  }, [sheetView, sheet]);

  const extraAction = (a: SheetExtra) => {
    if (typeof a === "object") {
      if ("shape" in a) return insertShape(a.shape);
      if ("cellStyle" in a) return applyStyle((st) => applyCellStyle(st, CELL_STYLES[a.cellStyle]));
      if ("paste" in a) return pasteMode(a.paste);
      if ("rotate" in a) return applyStyle((st) => ({ ...st, rotation: a.rotate || undefined }));
      if ("tabColor" in a) return setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, tabColor: a.tabColor ?? undefined })));
      if ("unhideSheet" in a) return setSheetHidden(a.unhideSheet, false);
      if ("special" in a) return selectSpecial(a.special);
      if ("symbol" in a) return typeIn(a.symbol);
      if ("useName" in a) return typeIn(a.useName, true);
      if ("themeFont" in a) return setBook((b) => ({ ...b, styles: [{ ...(b.styles[0] ?? {}), font: a.themeFont === "Calibri" ? undefined : a.themeFont }, ...b.styles.slice(1)] }));
      if ("view" in a) {
        return setSheetView(a.view);
      }
      const q = book.queries?.find((x) => x.name === a.query);
      return q && setQueryDialog({ initial: q });
    }
    if (moreAction(a)) return;
    switch (a) {
      case "find":
      case "replace":
      case "numberFormat":
      case "consolidate":
      case "views":
      case "slicer":
      case "timeline":
        return setExtraDialog(a);
      case "textBox":
        return setShapeEdit({ id: null, attrs: { kind: "textBox", widthMm: 50, heightMm: 25, fill: "#ffffff", line: "#000000", text: "", wrap: "inline" } });
      case "pivotChart":
        return openPivot(true);
      case "checkbox":
        return toggleCheckboxes();
      case "getData":
        return setQueryDialog({ initial: null });
      case "refreshAll":
        return void refreshAll();
      case "newComment":
      case "comments":
        return setCommentsOpen((v) => a === "newComment" || !v);
      case "formatObject": {
        const o = sheet.objects.find((x) => x.id === selectedObject);
        if (o?.shape) setShapeEdit({ id: o.id, attrs: { kind: o.shape.kind as ShapeAttrs["kind"], widthMm: pxMm(o.anchor.w), heightMm: pxMm(o.anchor.h), fill: o.shape.fill ?? null, line: o.shape.line ?? null, text: o.shape.text, wrap: "inline" } });
        else if (o?.slicer) setExtraDialog("slicerCaption");
        return;
      }
    }
  };

  // ---------------------------------------------------- objects and charts --

  const selObject: SheetObject | undefined = sheet.objects.find((o) => o.id === selectedObject);
  useEffect(() => {
    if (selectedObject && !selObject) setSelectedObject(null);
  }, [selectedObject, selObject]);
  useEffect(() => {
    if (!selObject && tab === "object") setTab("home");
  }, [selObject, tab]);
  const hasTable = !!tableAt(sheet, active.r, active.c);
  useEffect(() => {
    if (!hasTable && tab === "table") setTab("home");
  }, [hasTable, tab]);

  const patchObject = (id: string, f: (o: SheetObject) => SheetObject) => !blocked() && setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: sh.objects.map((o) => (o.id === id ? f(o) : o)) })));
  const deleteObject = () => {
    if (blocked()) return;
    if (!selectedObject) return;
    const id = selectedObject;
    setSelectedObject(null);
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: sh.objects.filter((o) => o.id !== id) })));
    grid.current?.focus();
  };
  const patchChart = (patch: Partial<Chart>) => selObject?.chart && patchObject(selObject.id, (o) => ({ ...o, chart: { ...o.chart!, ...patch } }));

  /** Anchor next to a data range (or at the visible selection). */
  const placeBeside = (rect: Rect, w: number, h: number) => ({ col: Math.min(MAX_COLS - 10, rect.c2 + 2), row: rect.r1, dx: 0, dy: 0, w, h });

  const insertChart = (kind: ChartKind) => {
    const r0 = effective(sel);
    const auto = r0.r1 === r0.r2 && r0.c1 === r0.c2;
    const rect = auto ? currentRegion(sheet, r0.r1, r0.c1) : r0;
    if (auto) {
      // A detected region ends before a totals row ("Summe", "Gesamt", …),
      // which would otherwise be counted twice.
      for (let r = rect.r1 + 1; r <= rect.r2; r++) {
        const v = cellValue(r, rect.c1);
        if (typeof v === "string" && /^(summe|gesamt|total|ergebnis|insgesamt)\b/i.test(v.trim())) {
          rect.r2 = r - 1;
          break;
        }
      }
    }
    if (!sheet.cells.size || (rect.r1 === rect.r2 && rect.c1 === rect.c2 && !sheet.cells.get(key(rect.r1, rect.c1)))) return notify(tl("Diagramm einfügen"), tl("Markieren Sie zuerst die Daten für das Diagramm."), "warning");
    const chart = chartFromRange(book, values, si, rect, kind);
    const id = newObjectId();
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: [...sh.objects, { id, type: "chart", anchor: placeBeside(rect, 480, 288), chart }] })));
    setSelectedObject(id);
    setTab("object");
  };

  const insertImage = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/bmp,image/svg+xml";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const src = String(reader.result);
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, 480 / img.naturalWidth, 360 / img.naturalHeight);
          const id = newObjectId();
          const at = sel;
          setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, objects: [...sh.objects, { id, type: "image", name: file.name, src, anchor: { col: at.c1, row: at.r1, dx: 0, dy: 0, w: Math.round(img.naturalWidth * scale), h: Math.round(img.naturalHeight * scale) } }] })));
          setSelectedObject(id);
        };
        img.src = src;
      };
      reader.readAsDataURL(file);
    };
    input.click();
  };

  const swapChart = () => {
    const c = selObject?.chart;
    if (!c || c.kind === "scatter") return;
    const range = chartRange(c);
    const m = range.match(/^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/);
    const target = m ? book.sheets.findIndex((x) => x.name.toLowerCase() === (m[1]?.replace(/''/g, "'") ?? m[2]).toLowerCase()) : si;
    const rect = parseRange((m ? m[3] : range).replace(/\$/g, ""));
    if (!rect || target < 0) return;
    // A series spanning one column means the chart is currently by columns.
    const ref = c.series[0]?.valRef ?? "";
    const cols = ref.match(/\$([A-Z]+)\$\d+:\$([A-Z]+)\$\d+$/);
    const byColumn = !cols || cols[1] === cols[2];
    patchChart({ series: chartFromRange(book, values, target, rect, c.kind, !byColumn).series });
  };

  // ------------------------------------------------------------- filters --

  const toggleFilter = () => {
    if (sheet.autoFilter) {
      const range = sheet.autoFilter.range;
      setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, autoFilter: undefined, hiddenRows: new Set([...sh.hiddenRows].filter((r) => r <= range.r1 || r > range.r2)) })));
      return;
    }
    const r0 = effective(sel);
    const auto = r0.r1 === r0.r2 && r0.c1 === r0.c2;
    const rect = auto ? currentRegion(sheet, r0.r1, r0.c1) : r0;
    if (auto) {
      // A detected region ends before a totals row ("Summe", "Gesamt", …),
      // which would otherwise be counted twice.
      for (let r = rect.r1 + 1; r <= rect.r2; r++) {
        const v = cellValue(r, rect.c1);
        if (typeof v === "string" && /^(summe|gesamt|total|ergebnis|insgesamt)\b/i.test(v.trim())) {
          rect.r2 = r - 1;
          break;
        }
      }
    }
    if (rect.r1 === rect.r2 && !sheet.cells.get(key(rect.r1, rect.c1))) return notify(tl("Filtern"), tl("Markieren Sie eine Zelle im Datenbereich."), "warning");
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, autoFilter: { range: rect, columns: [] } })));
  };

  const setFilterColumn = (col: number, vals: string[] | null, table?: string) =>
    setBook((b) => {
      const next = withSheet(b, b.active, (sh) => {
        if (table) {
          return {
            ...sh,
            tables: sh.tables.map((t) => {
              if (t.name !== table) return t;
              const columns = (t.filterColumns ?? []).filter((x) => x.col !== col);
              if (vals) columns.push({ col, values: vals });
              return { ...t, filterColumns: columns };
            }),
          };
        }
        if (!sh.autoFilter) return sh;
        const columns = sh.autoFilter.columns.filter((x) => x.col !== col);
        if (vals) columns.push({ col, values: vals });
        return { ...sh, autoFilter: { ...sh.autoFilter, columns } };
      });
      return applyFilter(next, next.active, values);
    });

  const sortFilterColumn = (col: number, asc: boolean, table?: string) => {
    const af = sheetFilters(sheet).find((f) => f.table === table);
    if (!af) return;
    setBook((b) => applyFilter(sortRange(b, b.active, af.range, af.range.c1 + col, asc, values, true), b.active, values));
  };

  // ------------------------------------------------- conditional formats --

  const addRule = (rule: CondRule) => {
    const rect = effective(sel);
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, condFormats: [...sh.condFormats, { ranges: [rect], rules: [rule] }] })));
  };

  const condAction = (a: CondAction, colors?: string[]) => {
    const rect = effective(sel);
    if (a === "dataBar") return addRule({ kind: "dataBar", colors });
    if (a === "colorScale") return addRule({ kind: "colorScale", colors });
    if (a === "manage") return setRulesOpen(true);
    if (a === "clearSheet") return setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, condFormats: [] })));
    if (a === "clearSelection")
      return setBook((b) =>
        withSheet(b, b.active, (sh) => ({
          ...sh,
          condFormats: sh.condFormats.filter((cf) => !cf.ranges.some((r) => r.r1 <= rect.r2 && r.r2 >= rect.r1 && r.c1 <= rect.c2 && r.c2 >= rect.c1)),
        })),
      );
    setCondDialog(a);
  };

  const deleteRule = (cf: CondFormat, rule: CondRule) =>
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, condFormats: sh.condFormats.map((x) => (x === cf ? { ...x, rules: x.rules.filter((r) => r !== rule) } : x)).filter((x) => x.rules.length) })));

  // --------------------------------------------------------------- names --

  const quoteSheet = (n: string) => (/^[A-Za-zÄÖÜäöüß_][\wÄÖÜäöüß.]*$/.test(n) ? n : `'${n.replace(/'/g, "''")}'`);
  const selRef = () => {
    const r = effective(sel);
    const abs = (rr: number, cc: number) => a1(rr, cc).replace(/^([A-Z]+)(\d+)$/, "$$$1$$$2");
    return `${quoteSheet(sheet.name)}!${abs(r.r1, r.c1)}${r.r1 === r.r2 && r.c1 === r.c2 ? "" : `:${abs(r.r2, r.c2)}`}`;
  };

  const nameValue = (n: DefinedName) => {
    const node = parsed(n.formula);
    if (node instanceof Error) return "#NAME?";
    const v = evaluate(node, evalContext(book, values, n.sheet ?? si, 0, 0));
    const first = Array.isArray(v) ? v[0]?.[0] ?? null : v;
    const text = formatValue(first, null).text;
    return Array.isArray(v) && (v.length > 1 || (v[0]?.length ?? 0) > 1) ? `{${text}; …}` : text;
  };

  const saveName = (n: DefinedName, prev: DefinedName | null) => setBook((b) => ({ ...b, names: prev ? b.names.map((x) => (x === prev ? n : x)) : [...b.names, n] }));


  // ------------------------------------------- validation, pivot, sparklines --

  const activeRule = validationAt(sheet, active.r, active.c);
  // ------------------------------------------------------------ tables --
  const activeTable = tableAt(sheet, active.r, active.c) ?? null;
  const inTotals = !!activeTable && activeTable.totalsRow && active.r === activeTable.range.r2;
  const openTableDialog = (style?: string) => {
    const r0 = effective(sel);
    const auto = r0.r1 === r0.r2 && r0.c1 === r0.c2;
    setTableDialog({ mode: "create", style, range: rangeName(auto ? currentRegion(sheet, r0.r1, r0.c1) : r0) });
  };
  const applyTableDialog = (text: string, header: boolean) => {
    const rect = parseRange(text.replace(/\$/g, "").replace(/^.*!/, ""));
    if (!rect || !tableDialog) return notify(tl("Ungültiger Bereich"), tl("Geben Sie einen Bereich wie A1:D20 an."), "error");
    if (tableDialog.mode === "resize") {
      if (!activeTable) return;
      const r = resizeTable(book, si, activeTable.name, rect);
      if (typeof r === "string") return notify(tl("Tabellengröße ändern"), r, "error");
      return setBook(r);
    }
    const r = createTable(book, si, rect, header, tableDialog.style ?? "TableStyleMedium2");
    if (typeof r === "string") return notify(tl("Tabelle erstellen"), r, "error");
    setBook(r.book);
    setSelection({ anchor: { r: r.table.range.r1 + 1, c: r.table.range.c1 }, focus: { r: r.table.range.r1 + 1, c: r.table.range.c1 } });
    setTab("table");
  };
  // ------------------------------------------------------------ what-if --
  const ref1 = (x: { sheet: number; r: number; c: number }) => refText(book, si, x);
  const runGoalSeek = (targetText: string, goal: number, changingText: string) => {
    const t = parseCell(targetText, book, si);
    const ch = parseCell(changingText, book, si);
    if (!t) return tl("Die Zielzelle muss ein Bezug auf eine einzelne Zelle sein.");
    if (!book.sheets[t.sheet].cells.get(key(t.r, t.c))?.f) return tl("Die Zielzelle muss eine Formel enthalten.");
    if (!ch) return tl("Die veränderbare Zelle muss ein Bezug auf eine einzelne Zelle sein.");
    const chCell = book.sheets[ch.sheet].cells.get(key(ch.r, ch.c));
    if (chCell?.f) return tl("Die veränderbare Zelle muss einen konstanten Wert enthalten.");
    const start = typeof chCell?.v === "number" ? chCell.v : 0;
    const r = goalSeek(book, t, goal, ch, start);
    const before = book;
    // Rounded to 12 significant digits (the search stops within its tolerance).
    const value = Number(r.value.toPrecision(12));
    setBook(setCells(book, ch.sheet, [{ r: ch.r, c: ch.c, cell: { ...(chCell ?? {}), v: value, f: undefined } }]));
    setWhatIf(null);
    setWhatIfResult({
      title: tl("Status der Zielwertsuche"),
      message: r.found ? tl("Zielwertsuche hat für die Zelle {0} eine Lösung gefunden.", ref1(t)) : tl("Zielwertsuche hat für die Zelle {0} keine Lösung gefunden.", ref1(t)),
      details: [tl("Zielwert: {0}", formatValue(goal, null).text), tl("Aktueller Wert: {0}", formatValue(Number(r.result.toPrecision(12)), null).text)],
      restore: before,
    });
    return null;
  };
  const applyDataTable = (rowText: string, colText: string) => {
    const r = effective(sel);
    if (r.r2 - r.r1 < 1 || r.c2 - r.c1 < 1) return tl("Markieren Sie zuerst den ganzen Datentabellenbereich (mindestens 2 × 2 Zellen).");
    const ri = rowText.trim() ? parseCell(rowText, book, si) : null;
    const ci = colText.trim() ? parseCell(colText, book, si) : null;
    if ((rowText.trim() && !ri) || (colText.trim() && !ci) || (!ri && !ci)) return tl("Geben Sie eine gültige Eingabezelle an.");
    if ((ri && ri.sheet !== si) || (ci && ci.sheet !== si)) return tl("Die Eingabezelle muss auf dem aktiven Blatt liegen.");
    const abs = (rr: number, cc: number) => `$${colName(cc)}$${rr + 1}`;
    const updates: { r: number; c: number; cell: SCell }[] = [];
    for (let rr = r.r1 + 1; rr <= r.r2; rr++)
      for (let cc = r.c1 + 1; cc <= r.c2; cc++) {
        let f: string;
        if (ri && ci) f = `MULTIPLE.OPERATIONS(${abs(r.r1, r.c1)},${abs(ri.r, ri.c)},${abs(r.r1, cc)},${abs(ci.r, ci.c)},${abs(rr, r.c1)})`;
        else if (ci) f = `MULTIPLE.OPERATIONS(${abs(r.r1, cc)},${abs(ci.r, ci.c)},${abs(rr, r.c1)})`;
        else f = `MULTIPLE.OPERATIONS(${abs(rr, r.c1)},${abs(ri!.r, ri!.c)},${abs(r.r1, cc)})`;
        updates.push({ r: rr, c: cc, cell: { ...(sheet.cells.get(key(rr, cc)) ?? {}), f, v: undefined } });
      }
    setBook((b) => setCells(b, si, updates));
    setWhatIf(null);
    return null;
  };
  const scenarioCells = (sc: Scenario) => sc.cells.map((c) => a1(c.r, c.c)).join(";");
  const saveScenario = (name: string, cellsText: string, vals: string[], comment: string, prev: Scenario | null) => {
    if (!name) return tl("Geben Sie einen Namen ein.");
    if (sheet.scenarios.some((x) => x !== prev && x.name.toLowerCase() === name.toLowerCase())) return tl("Ein Szenario mit diesem Namen ist bereits vorhanden.");
    const cells = parseRefs(cellsText, book, si);
    if (!cells || cells.some((c) => c.sheet !== si)) return tl("Die veränderbaren Zellen müssen Bezüge auf dem aktiven Blatt sein.");
    if (cells.length > 32) return tl("Ein Szenario kann höchstens 32 veränderbare Zellen haben.");
    if (cells.some((c) => sheet.cells.get(key(c.r, c.c))?.f)) return tl("Veränderbare Zellen dürfen keine Formeln enthalten.");
    const sc: Scenario = { name, comment: comment.trim() || undefined, cells: cells.map((c, i) => ({ r: c.r, c: c.c, v: vals[i] ?? editText(cellValue(c.r, c.c), null) })) };
    setBook((b) => withSheet(b, si, (sh) => ({ ...sh, scenarios: prev ? sh.scenarios.map((x) => (x === prev ? sc : x)) : [...sh.scenarios, sc] })));
    return null;
  };
  const showScenario = (sc: Scenario) =>
    setBook((b) =>
      setCells(
        b,
        si,
        sc.cells.map((c) => {
          const p = parseInput(c.v);
          return { r: c.r, c: c.c, cell: { ...(b.sheets[si].cells.get(key(c.r, c.c)) ?? {}), v: p.v ?? undefined, f: undefined } };
        }),
      ),
    );
  const scenarioSummary = (resultText: string) => {
    const results = resultText.trim() ? parseRefs(resultText, book, si) : [];
    if (!results) return tl("Ungültiger Bezug für die Ergebniszellen.");
    const all = sheet.scenarios;
    const changing = [...new Map(all.flatMap((sc) => sc.cells.map((c) => [key(c.r, c.c), c] as const))).values()];
    let title = tl("Szenariobericht");
    for (let i = 2; book.sheets.some((x) => x.name.toLowerCase() === title.toLowerCase()); i++) title = tl("Szenariobericht {0}", i);
    const out = newSheet(title);
    const put = (r: number, c: number, v: Scalar) => v !== null && !isError(v) && out.cells.set(key(r, c), { v: v as number | string | boolean });
    put(0, 0, tl("Szenariobericht"));
    put(2, 1, tl("Aktuelle Werte:"));
    all.forEach((sc, i) => put(2, 2 + i, sc.name));
    put(3, 0, tl("Veränderbare Zellen:"));
    changing.forEach((c, j) => {
      const cur = cellValue(c.r, c.c);
      out.cells.set(key(4 + j, 0), { v: `$${colName(c.c)}$${c.r + 1}` });
      put(4 + j, 1, cur);
      all.forEach((sc, i) => {
        const hit = sc.cells.find((x) => x.r === c.r && x.c === c.c);
        put(4 + j, 2 + i, hit ? parseInput(hit.v).v ?? hit.v : cur);
      });
    });
    const base = 5 + changing.length;
    if (results.length) {
      put(base, 0, tl("Ergebniszellen:"));
      results.forEach((rc, j) => {
        out.cells.set(key(base + 1 + j, 0), { v: refText(book, si, rc) });
        put(base + 1 + j, 1, rc.sheet === si ? cellValue(rc.r, rc.c) : values[rc.sheet]?.get(key(rc.r, rc.c)) ?? null);
        all.forEach((sc, i) => {
          const ov = new Map(sc.cells.map((x) => [`${si}:${key(x.r, x.c)}`, (parseInput(x.v).v ?? x.v) as Scalar]));
          put(base + 1 + j, 2 + i, evaluatorWith(book, ov)(rc.sheet, rc.r, rc.c));
        });
      });
    }
    setBook((b) => ({ ...b, sheets: [...b.sheets, { ...out, cols: new Map([[0, 160], [1, 110]]) }], active: b.sheets.length }));
    setWhatIf(null);
    return null;
  };
  // Solver model: kept in hidden defined names (solver_opt, …), as .xlsx files store it.
  const solverForm = (): SolverForm => {
    const nm = (n: string) => book.names.find((x) => x.name.toLowerCase() === n && x.sheet === si)?.formula;
    const refOut = (f?: string) => (f ? f.replace(new RegExp(`^'?${sheet.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'?!`), "") : "");
    const num = Number(nm("solver_num") ?? 0);
    const rel: Record<string, SolverForm["constraints"][number]["op"]> = { "1": "<=", "2": "=", "3": ">=", "4": "int", "5": "bin" };
    return {
      target: refOut(nm("solver_opt")) || a1(active.r, active.c).replace(/^([A-Z]+)(\d+)$/, "$$$1$$$2"),
      goal: nm("solver_typ") === "2" ? "min" : nm("solver_typ") === "3" ? "value" : "max",
      value: nm("solver_val") ?? "0",
      vars: refOut(nm("solver_adj")),
      constraints: Array.from({ length: num }, (_, i) => ({ cell: refOut(nm(`solver_lhs${i + 1}`)), op: rel[nm(`solver_rel${i + 1}`) ?? "1"] ?? "<=", rhs: refOut(nm(`solver_rhs${i + 1}`)) })).filter((c) => c.cell),
      nonNegative: nm("solver_neg") !== "2",
      method: nm("solver_eng") === "2" ? "simplex" : nm("solver_eng") === "1" ? "nonlinear" : "auto",
    };
  };
  const saveSolverForm = (f: SolverForm) => {
    const q = /^[A-Za-zÄÖÜäöüß_][\wÄÖÜäöüß.]*$/.test(sheet.name) ? sheet.name : `'${sheet.name.replace(/'/g, "''")}'`;
    const refIn = (t: string) => t.trim().split(";").map((x) => (x.includes("!") || !/[A-Za-z]/.test(x) ? x.trim() : `${q}!${x.trim()}`)).join(",");
    const rel: Record<string, string> = { "<=": "1", "=": "2", ">=": "3", int: "4", bin: "5" };
    const names: DefinedName[] = [
      { name: "solver_opt", formula: refIn(f.target) },
      { name: "solver_typ", formula: f.goal === "max" ? "1" : f.goal === "min" ? "2" : "3" },
      { name: "solver_val", formula: String(Number(f.value.replace(",", ".")) || 0) },
      { name: "solver_adj", formula: refIn(f.vars) },
      { name: "solver_num", formula: String(f.constraints.length) },
      { name: "solver_neg", formula: f.nonNegative ? "1" : "2" },
      { name: "solver_eng", formula: f.method === "simplex" ? "2" : "1" },
      { name: "solver_ver", formula: "3" },
      ...f.constraints.flatMap((c, i) => [
        { name: `solver_lhs${i + 1}`, formula: refIn(c.cell) },
        { name: `solver_rel${i + 1}`, formula: rel[c.op] },
        { name: `solver_rhs${i + 1}`, formula: c.op === "int" ? "integer" : c.op === "bin" ? "binary" : /[A-Za-z]/.test(c.rhs) ? refIn(c.rhs) : String(Number(c.rhs.replace(",", ".")) || 0) },
      ]),
    ].map((n) => ({ ...n, sheet: si, hidden: true }));
    setBook((b) => ({ ...b, names: [...b.names.filter((n) => !(n.sheet === si && n.name.startsWith("solver_"))), ...names] }));
  };
  const runSolver = (f: SolverForm) => {
    saveSolverForm(f);
    const target = parseCell(f.target, book, si);
    const vars = parseRefs(f.vars, book, si);
    if (!target) return tl("„Ziel festlegen“ muss ein Bezug auf eine einzelne Zelle sein.");
    if (!vars) return tl("Geben Sie die Variablenzellen an (z. B. B2:B5).");
    if (vars.some((v) => book.sheets[v.sheet].cells.get(key(v.r, v.c))?.f)) return tl("Variablenzellen dürfen keine Formeln enthalten.");
    const constraints: Constraint[] = [];
    for (const c of f.constraints) {
      const cells = parseRefs(c.cell, book, si);
      if (!cells) return tl("Ungültiger Bezug in der Nebenbedingung „{0}“.", c.cell);
      const rhsRef = /[A-Za-z]/.test(c.rhs) ? parseCell(c.rhs, book, si) : null;
      const rhs = rhsRef ?? Number(c.rhs.replace(",", "."));
      if (c.op !== "int" && c.op !== "bin" && rhsRef === null && !Number.isFinite(rhs as number)) return tl("Ungültige Nebenbedingung „{0}“.", c.rhs);
      for (const cell of cells) constraints.push({ cell, op: c.op, rhs: c.op === "int" || c.op === "bin" ? undefined : rhs });
    }
    const start = vars.map((v) => {
      const x = values[v.sheet]?.get(key(v.r, v.c)) ?? book.sheets[v.sheet].cells.get(key(v.r, v.c))?.v;
      return typeof x === "number" ? x : 0;
    });
    const r = solve(book, { target, goal: f.goal, value: Number(f.value.replace(",", ".")) || 0, vars, constraints, nonNegative: f.nonNegative, method: f.method }, start);
    const before = book;
    let nb = book;
    vars.forEach((v, i) => {
      const x = Number(r.x[i].toPrecision(12));
      nb = setCells(nb, v.sheet, [{ r: v.r, c: v.c, cell: { ...(nb.sheets[v.sheet].cells.get(key(v.r, v.c)) ?? {}), v: x, f: undefined } }]);
    });
    setBook(nb);
    setWhatIf(null);
    setWhatIfResult({ title: tl("Solver-Ergebnisse"), message: r.message, details: [tl("Zielwert: {0}", formatValue(Number(r.objective.toPrecision(12)), null).text), r.linear ? tl("Lösungsmethode: Simplex-LP") : tl("Lösungsmethode: GRG-Nichtlinear (Nelder-Mead)")], restore: before });
    return null;
  };

  const tableOption = (patch: Parameters<typeof setTableOption>[3]) => {
    if (!activeTable) return;
    setBook((b) => {
      let nb = setTableOption(b, si, activeTable.name, patch);
      // Without filter buttons the filtered rows are shown again.
      if (patch.filter === false) nb = withSheet(nb, si, (sh) => ({ ...sh, hiddenRows: new Set([...sh.hiddenRows].filter((r) => r < activeTable.range.r1 || r > activeTable.range.r2)) }));
      return nb;
    });
  };
  const selValidation = sheet.validations.find((v) => v.ranges.some((x) => x.r1 <= sel.r2 && x.r2 >= sel.r1 && x.c1 <= sel.c2 && x.c2 >= sel.c1)) ?? null;

  const applyValidation = (v: Validation | null) => {
    const rect = effective(sel);
    setBook((b) =>
      withSheet(b, b.active, (sh) => {
        // The selection replaces the rules it overlaps.
        const rest = sh.validations
          .map((x) => ({ ...x, ranges: x.ranges.filter((r) => r.r2 < rect.r1 || r.r1 > rect.r2 || r.c2 < rect.c1 || r.c1 > rect.c2) }))
          .filter((x) => x.ranges.length);
        return { ...sh, validations: v ? [...rest, { ...v, ranges: [rect] }] : rest };
      }),
    );
  };

  const openPivot = (chart = false) => {
    const r0 = effective(sel);
    const auto = r0.r1 === r0.r2 && r0.c1 === r0.c2;
    const rect = auto ? currentRegion(sheet, r0.r1, r0.c1) : r0;
    if (auto) {
      // A detected region ends before a totals row ("Summe", "Gesamt", …),
      // which would otherwise be counted twice.
      for (let r = rect.r1 + 1; r <= rect.r2; r++) {
        const v = cellValue(r, rect.c1);
        if (typeof v === "string" && /^(summe|gesamt|total|ergebnis|insgesamt)\b/i.test(v.trim())) {
          rect.r2 = r - 1;
          break;
        }
      }
    }
    if (rect.r2 <= rect.r1) return notify(tl("PivotTable"), tl("Markieren Sie einen Datenbereich mit Überschriften."), "warning");
    setPivot({ rect, chart });
  };

  const createPivot = (rowCol: number, colCol: number | null, valCol: number, agg: Parameters<typeof buildPivot>[7], opts: PivotOptions) => {
    if (!pivot) return;
    const { rect } = pivot;
    const { sheet: out, styles } = buildPivot(book, values, si, rect, rect.c1 + rowCol, colCol === null ? null : rect.c1 + colCol, rect.c1 + valCol, agg, { ...opts, filterCol: opts.filterCol === undefined ? undefined : rect.c1 + opts.filterCol });
    let n = 1;
    while (book.sheets.some((x) => x.name.toLowerCase() === `pivottable${n}`)) n++;
    out.name = `PivotTable${n}`;
    if (pivot.chart) {
      // PivotChart: a chart over the pivot's rows (without the grand total).
      const used = usedRange(out);
      if (used) {
        const next: Book = { ...book, styles, sheets: [...book.sheets, out], active: book.sheets.length };
        const vals = calculate(next);
        const ns = next.sheets.length - 1;
        let top = used.r1;
        while (top < used.r2 && (out.cells.get(key(top, used.c1 + 1))?.v === undefined && !out.cells.get(key(top, used.c1 + 1))?.f)) top++;
        let bottom = used.r2;
        const label = (r: number) => String(displayText(next, vals, ns, r, used.c1));
        if (/^(gesamt|summe|total)/i.test(label(bottom))) bottom--;
        let right = used.c2;
        if (/^(gesamt|summe|total)/i.test(String(displayText(next, vals, ns, top, right)))) right--;
        const chart = chartFromRange(next, vals, ns, { r1: top, c1: used.c1, r2: Math.max(top + 1, bottom), c2: Math.max(used.c1 + 1, right) }, "column");
        out.objects = [...out.objects, { id: newObjectId(), type: "chart", anchor: { col: used.c2 + 2, row: used.r1, dx: 0, dy: 0, w: 480, h: 288 }, chart: { ...chart, title: tl("PivotChart") } }];
      }
    }
    setBook((b) => ({ ...b, styles, sheets: [...b.sheets, out], active: b.sheets.length }));
    setSelection(one(0, 0));
  };

  const sparkDefaults = () => {
    const r = effective(sel);
    const quote = (n: string) => (/^[A-Za-zÄÖÜäöüß_][\wÄÖÜäöüß.]*$/.test(n) ? n : `'${n.replace(/'/g, "''")}'`);
    const single = r.r1 === r.r2 && r.c1 === r.c2;
    return { data: single ? "" : `${quote(sheet.name)}!${rangeName(r)}`, location: single ? a1(r.r1, r.c1) : rangeName({ r1: r.r1, c1: r.c2 + 1, r2: r.r2, c2: r.c2 + 1 }) };
  };

  const createSparklines = (data: string, location: string) => {
    const m = data.trim().replace(/^=/, "").match(/^(?:(.+)!)?(.+)$/);
    const src = m ? parseRange(m[2].replace(/\$/g, "")) : null;
    const loc = parseRange(location.trim().replace(/\$/g, ""));
    if (!src || !loc || !sparkKind) return notify(tl("Sparklines"), tl("Bitte gültige Bereiche angeben."), "warning");
    const prefix = m?.[1] ? `${m[1]}!` : `${sheet.name.match(/^[A-Za-zÄÖÜäöüß_][\wÄÖÜäöüß.]*$/) ? sheet.name : `'${sheet.name.replace(/'/g, "''")}'`}!`;
    const rows = src.r2 - src.r1 + 1;
    const cells: { r: number; c: number }[] = [];
    for (let r = loc.r1; r <= loc.r2; r++) for (let c = loc.c1; c <= loc.c2; c++) cells.push({ r, c });
    const byRow = cells.length === rows || src.r1 === src.r2;
    const added = cells.map((cell, i) => {
      const range = byRow ? { r1: src.r1 + Math.min(i, rows - 1), c1: src.c1, r2: src.r1 + Math.min(i, rows - 1), c2: src.c2 } : { r1: src.r1, c1: src.c1 + i, r2: src.r2, c2: src.c1 + i };
      return { ...cell, source: `${prefix}${rangeName(range)}`, kind: sparkKind, color: "#376092", negativeColor: "#d00000", markers: sparkKind === "line" };
    });
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, sparklines: [...sh.sparklines.filter((x) => !added.some((a) => a.r === x.r && a.c === x.c)), ...added] })));
  };

  const pickFromList = (text: string) => {
    setListPop(null);
    if (listPop?.onPick) return listPop.onPick(text);
    setBook((b) => {
      const cell = b.sheets[b.active].cells.get(key(active.r, active.c));
      const parsedInput = parseInput(text);
      return setCells(b, b.active, [{ r: active.r, c: active.c, cell: { ...(cell ?? {}), f: undefined, v: parsedInput.v ?? text } }]);
    });
    grid.current?.focus();
  };

  // ------------------------------------------------------------ status bar --

  const stats = useMemo(() => {
    const r = effective(sel);
    if (r.r1 === r.r2 && r.c1 === r.c2) return null;
    let n = 0;
    let count = 0;
    let sum = 0;
    for (const [k, c] of sheet.cells) {
      const p = unkey(k);
      if (p.r < r.r1 || p.r > r.r2 || p.c < r.c1 || p.c > r.c2) continue;
      const v = c.f ? values[si]?.get(k) : c.v;
      if (v === null || v === undefined || v === "") continue;
      count++;
      if (typeof v === "number") {
        n++;
        sum += v;
      }
    }
    if (!count) return null;
    return { count, n, sum, avg: n ? sum / n : 0 };
  }, [sel, sheet, values, si, effective]);

  const fmtNum = (v: number) => formatValue(Math.round(v * 1e10) / 1e10, null).text;

  // -------------------------------------------------------------- render --

  // A spilled cell shows the formula of its dynamic array (greyed).
  const spillAnchor = !editing && !sheet.cells.get(key(active.r, active.c)) ? spillInfo(values)?.owner[si]?.get(key(active.r, active.c)) : undefined;
  const fxText = editing ? editing.text : formulaHidden(book, sheet, active.r, active.c) ? "" : spillAnchor !== undefined ? cellEditText(unkey(spillAnchor).r, unkey(spillAnchor).c) : cellEditText(active.r, active.c);
  const nameText = nameBox ?? (sel.r1 === sel.r2 && sel.c1 === sel.c2 ? a1(active.r, active.c) : editing ? a1(active.r, active.c) : `${Math.min(sel.r2, MAX_ROWS - 1) - sel.r1 + 1}Z × ${Math.min(sel.c2, MAX_COLS - 1) - sel.c1 + 1}S`);

  const a11yIssues = useMemo(
    () =>
      a11yOpen
        ? checkBook(book, {
            select: (sheetIndex, r) => {
              if (sheetIndex !== book.active) setBook((b) => ({ ...b, active: sheetIndex }));
              setSelection({ anchor: { r: r.r1, c: r.c1 }, focus: { r: r.r2, c: r.c2 } });
            },
            selectObject: (sheetIndex, id) => {
              if (sheetIndex !== book.active) setBook((b) => ({ ...b, active: sheetIndex }));
              setSelectedObject(id);
            },
            editAlt: (sheetIndex, id, alt) => setAltFor({ sheet: sheetIndex, id, alt }),
            rename: (index) => setRenaming({ index, name: book.sheets[index].name }),
            headerRow: (sheetIndex, name) => setBook((b) => withSheet(b, sheetIndex, (sh) => ({ ...sh, tables: sh.tables.map((t) => (t.name === name ? { ...t, headerRow: true } : t)) }))),
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [a11yOpen, book, a11yTick],
  );

  const startRecording = (name: string) => {
    recorder.current = { name, rec: new SheetRecorder() };
    setRecording(true);
    setMacrosOpen(null);
    notify(tl("Makro wird aufgezeichnet"), tl("Eingaben und Formatierungen werden als Skript aufgezeichnet."));
  };
  const stopRecording = () => {
    const r = recorder.current;
    recorder.current = null;
    setRecording(false);
    if (!r) return;
    const m = storeMacro("sheets", r.name, r.rec.script());
    setMacrosOpen({ id: m.id });
  };
  const runMacro = (code: string) => {
    if (blocked()) return { log: [], error: tl("Das Blatt ist geschützt.") };
    const res = runSheetMacro(code, book, sel);
    if (!res.error) {
      setBook(res.book);
      if (res.select) {
        const t = res.select;
        if (t.sheet !== res.book.active) setBook((b) => ({ ...b, active: t.sheet }));
        setSelection({ anchor: { r: t.rect.r1, c: t.rect.c1 }, focus: { r: t.rect.r2, c: t.rect.c2 } });
      }
    }
    return res;
  };

  const goTo = (text: string) => {
    const t = text.trim();
    const named = book.names.find((n) => n.name.toLowerCase() === t.toLowerCase() && (n.sheet === undefined || n.sheet === si));
    if (named) {
      const m = named.formula.match(/^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/);
      const target = m ? book.sheets.findIndex((x) => x.name.toLowerCase() === (m[1]?.replace(/''/g, "'") ?? m[2]).toLowerCase()) : si;
      const rr = parseRange((m ? m[3] : named.formula).replace(/\$/g, ""));
      if (rr && target >= 0) {
        if (target !== si) setBook((b) => ({ ...b, active: target }));
        setSelection({ anchor: { r: rr.r1, c: rr.c1 }, focus: { r: rr.r2, c: rr.c2 } });
        setNameBox(null);
        grid.current?.focus();
        return;
      }
    }
    if (!parseRange(t) && validName(t)) {
      // Typing a new name defines it for the selection.
      saveName({ name: t, formula: selRef() }, null);
      notify(tl("Name „{0}“ definiert", t));
      setNameBox(null);
      grid.current?.focus();
      return;
    }
    const r = parseRange(t);
    if (r) {
      setSelection({ anchor: { r: r.r1, c: r.c1 }, focus: { r: r.r2, c: r.c2 } });
      grid.current?.focus();
    } else notify(tl("Ungültiger Bezug"), t, "warning");
    setNameBox(null);
  };

  // ------------------------------------------------------ review / protection --

  /** On a protected sheet: is `rect` (default: any change) blocked? Tells the user. */
  function blocked(rect?: Rect): boolean {
    if (!sheet.protection || (rect && !rangeLocked(book, sheet, rect))) return false;
    notify(tl("Geschütztes Blatt"), PROTECTED_MESSAGE, "warning");
    return true;
  }
  /** Blocked unless the protection allows `what`. */
  function blockedBy(what: keyof Protection): boolean {
    return !!sheet.protection && !sheet.protection[what] && blocked();
  }
  function structureBlocked(): boolean {
    if (!book.protectStructure) return false;
    notify(tl("Arbeitsmappe geschützt"), tl("Die Struktur der Arbeitsmappe ist geschützt. Blätter können nicht eingefügt, gelöscht, verschoben oder umbenannt werden."), "warning");
    return true;
  }

  const noteAt = (r: number, c: number) => sheet.notes.find((n) => n.r === r && n.c === c);
  const patchNotes = (f: (notes: Book["sheets"][number]["notes"]) => Book["sheets"][number]["notes"]) => setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, notes: f(sh.notes) })));
  const onNote = (a: "new" | "edit" | "delete" | "prev" | "next" | "toggle" | "showAll") => {
    if (a === "showAll") return setNotesShown((x) => !x);
    if (a === "prev" || a === "next") {
      const sorted = [...sheet.notes].sort((x, y) => x.r - y.r || x.c - y.c);
      if (!sorted.length) return notify(tl("Keine Notizen auf diesem Blatt"));
      const after = (n: { r: number; c: number }) => n.r > active.r || (n.r === active.r && n.c > active.c);
      const target = a === "next" ? (sorted.find(after) ?? sorted[0]) : ([...sorted].reverse().find((n) => n.r < active.r || (n.r === active.r && n.c < active.c)) ?? sorted[sorted.length - 1]);
      setSelection(one(target.r, target.c));
      grid.current?.focus();
      return;
    }
    if (blocked()) return;
    if (a === "delete") return patchNotes((ns) => ns.filter((n) => !(n.r >= sel.r1 && n.r <= sel.r2 && n.c >= sel.c1 && n.c <= sel.c2)));
    if (a === "toggle") return patchNotes((ns) => ns.map((n) => (n.r === active.r && n.c === active.c ? { ...n, visible: !n.visible } : n)));
    setNoteDialog({ r: active.r, c: active.c });
  };
  const saveNote = (text: string) => {
    if (!noteDialog) return;
    const { r, c } = noteDialog;
    const old = noteAt(r, c);
    patchNotes((ns) => [...ns.filter((n) => !(n.r === r && n.c === c)), ...(text.trim() ? [{ ...old, r, c, text, author: old?.author ?? (book.author || undefined) }] : [])]);
    setNoteDialog(null);
    grid.current?.focus();
  };

  const linkAtCell = (r: number, c: number) => sheet.links.find((l) => l.r === r && l.c === c);
  const openLinkDialog = () => {
    if (blocked({ r1: active.r, c1: active.c, r2: active.r, c2: active.c })) return;
    const l = linkAtCell(active.r, active.c);
    const text = displayText(book, values, si, active.r, active.c);
    setLinkDialog({ r: active.r, c: active.c, form: linkForm(l?.target ?? "", text, l?.tooltip, book.sheets.map((x) => x.name)), editing: !!l });
  };
  const applyLink = (f: LinkForm) => {
    if (!linkDialog) return;
    const { r, c } = linkDialog;
    const target = linkTarget(f);
    const text = f.text || (f.kind === "place" ? `${f.sheet}!${f.cell}` : f.kind === "mail" ? f.target : target);
    setBook((b) => {
      const cell = b.sheets[b.active].cells.get(key(r, c));
      const shown = displayText(b, values, b.active, r, c);
      const withText = cell?.f || shown === text ? b : setCells(b, b.active, [{ r, c, cell: { ...cell, f: undefined, v: text } }]);
      return withSheet(withText, b.active, (sh) => ({ ...sh, links: [...sh.links.filter((l) => !(l.r === r && l.c === c)), { r, c, target, tooltip: f.tooltip || undefined }] }));
    });
    setLinkDialog(null);
    grid.current?.focus();
  };
  const removeLink = () => {
    if (!linkDialog) return;
    const { r, c } = linkDialog;
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, links: sh.links.filter((l) => !(l.r === r && l.c === c)) })));
    setLinkDialog(null);
  };
  const openLink = (l: { target: string }) => {
    if (l.target.startsWith("#")) {
      const place = placeOf(l.target);
      const si2 = place.sheet !== null ? book.sheets.findIndex((x) => x.name === place.sheet) : book.active;
      const at = parseA1(place.cell.replace(/\$/g, "").split(":")[0]);
      if (si2 < 0 || !at) return notify(tl("Bezug ist ungültig"), l.target, "warning");
      setBookState((b) => ({ ...b, active: si2 }));
      setSelection(one(at.r, at.c));
      return;
    }
    void api.openExternal(l.target).catch((e) => notify(tl("Link konnte nicht geöffnet werden"), errorMessage(e), "error"));
  };

  const protectSheet = async (password: string, allow: Partial<Protection>) => {
    const p = await protectionFor(password, allow);
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, protection: p })));
    setProtectDialog(null);
  };
  const unprotect = async (password: string) => {
    if (!sheet.protection || !(await checkPassword(sheet.protection, password))) return false;
    setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, protection: undefined })));
    setProtectDialog(null);
    return true;
  };
  const toggleProtect = () => {
    if (!sheet.protection) return setProtectDialog("protect");
    const hashed = sheet.protection.password || sheet.protection.hash || sheet.protection.odfKey;
    if (hashed) return setProtectDialog("unprotect");
    void unprotect("");
  };
  const toggleCellFlag = (k: "locked" | "hideFormula") => {
    if (sheet.protection) return;
    const on = k === "locked" ? activeStyle.locked !== false : !!activeStyle.hideFormula;
    setBook((b) => styleRange(b, b.active, effective(sel), (st) => ({ ...st, [k]: k === "locked" ? (on ? false : undefined) : on ? undefined : true })));
  };

  /** Group / ungroup the selected rows or columns (outline levels 1–7). */
  const group = (what: "rows" | "cols", on: boolean) => {
    if (blocked()) return;
    const [a, z] = what === "rows" ? [sel.r1, Math.min(sel.r2, MAX_ROWS - 1)] : [sel.c1, Math.min(sel.c2, MAX_COLS - 1)];
    if (z - a > 100_000) return;
    setBook((b) =>
      withSheet(b, b.active, (sh) => {
        const levels = new Map(what === "rows" ? sh.rowLevels : sh.colLevels);
        for (let i = a; i <= z; i++) {
          const l = (levels.get(i) ?? 0) + (on ? 1 : -1);
          if (l <= 0) levels.delete(i);
          else levels.set(i, Math.min(7, l));
        }
        return what === "rows" ? { ...sh, rowLevels: levels } : { ...sh, colLevels: levels };
      }),
    );
  };
  const outline = (axis: "row" | "col", indices: number[], hide: boolean) =>
    setBook((b) =>
      withSheet(b, b.active, (sh) => {
        const set = new Set(axis === "row" ? sh.hiddenRows : sh.hiddenCols);
        for (const i of indices) hide ? set.add(i) : set.delete(i);
        return axis === "row" ? { ...sh, hiddenRows: set } : { ...sh, hiddenCols: set };
      }),
    );

  const setSheetHidden = (index: number, hidden: boolean) => {
    if (structureBlocked()) return;
    if (hidden && book.sheets.filter((x) => !x.hidden).length <= 1) return notify(tl("Ausblenden nicht möglich"), tl("Eine Arbeitsmappe muss mindestens ein sichtbares Blatt enthalten."), "warning");
    setBook((b) => {
      const sheets = b.sheets.map((x, i) => (i === index ? { ...x, hidden } : x));
      const activeNow = hidden && b.active === index ? sheets.findIndex((x) => !x.hidden) : hidden ? b.active : index;
      return { ...b, sheets, active: activeNow };
    });
  };

  const patchPage = (patch: Partial<PageSetup>) => setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, page: { ...(sh.page ?? DEFAULT_PAGE), ...patch } })));
  const setPrintArea = (on: boolean) => patchPage({ printArea: on ? rangeName(effective(sel)) : undefined });
  const pageBreak = (a: "insert" | "remove" | "reset") => {
    const pg = pageOf(sheet);
    if (a === "reset") return patchPage({ rowBreaks: undefined, colBreaks: undefined });
    // A whole row/column selected breaks only that axis, a cell breaks both.
    const r = active.r;
    const c = active.c;
    const rowsOnly = sel.c1 === 0 && sel.c2 >= MAX_COLS - 1;
    const colsOnly = sel.r1 === 0 && sel.r2 >= MAX_ROWS - 1;
    const toggle = (list: number[] | undefined, i: number, on: boolean) => {
      const next = (list ?? []).filter((x) => x !== i);
      if (on && i > 0) next.push(i);
      next.sort((x, y) => x - y);
      return next.length ? next : undefined;
    };
    const on = a === "insert";
    patchPage({
      rowBreaks: colsOnly ? pg.rowBreaks : toggle(pg.rowBreaks, r, on),
      colBreaks: rowsOnly ? pg.colBreaks : toggle(pg.colBreaks, c, on),
    });
  };

  // ------------------------------------------------- auditing / data tools --

  const arrows = arrowState.sheet === si ? arrowState.list : [];
  const trace = (a: "pre" | "dep" | "clear") => {
    if (a === "clear") return setArrows({ sheet: si, list: [] });
    const has = (x: Arrow) => arrows.some((y) => y.to.r === x.to.r && y.to.c === x.to.c && y.from.r1 === x.from.r1 && y.from.c1 === x.from.c1 && y.from.r2 === x.from.r2 && y.from.c2 === x.from.c2 && !!y.external === !!x.external);
    // Repeated clicks go one level further.
    let found: Arrow[];
    if (a === "pre") {
      const targets = [{ r: active.r, c: active.c }, ...arrows.filter((x) => !x.external && x.from.r1 === x.from.r2 && x.from.c1 === x.from.c2).map((x) => ({ r: x.from.r1, c: x.from.c1 }))];
      found = targets.flatMap((t) => precedentArrows(book, si, t.r, t.c)).filter((x) => !has(x));
      if (!sheet.cells.get(key(active.r, active.c))?.f) return notify(tl("Spur zum Vorgänger"), tl("Die aktive Zelle enthält keine Formel."), "warning");
    } else {
      const sources = [{ r: active.r, c: active.c }, ...arrows.filter((x) => !x.external).map((x) => x.to)];
      found = sources.flatMap((t) => dependentArrows(book, si, t.r, t.c)).filter((x) => !has(x));
      if (!found.length && !arrows.length) return notify(tl("Spur zum Nachfolger"), tl("Keine Formel verweist auf die aktive Zelle."), "warning");
    }
    const uniq = new Map([...arrows, ...found].map((x) => [JSON.stringify(x), x]));
    setArrows({ sheet: si, list: [...uniq.values()] });
  };

  const errorCheck = () => {
    const e = nextError(book, values, si, active.r, active.c);
    if (!e) return notify(tl("Fehlerüberprüfung"), tl("Die Fehlerüberprüfung für das gesamte Blatt ist abgeschlossen."), "success");
    setSelection(one(e.r, e.c));
    const code = ERROR_TEXT[e.code] ?? e.code;
    notify(tl("Fehler in {0}: {1}", a1(e.r, e.c), code), ERROR_HELP[e.code] ?? tl("Die Formel liefert einen Fehler."), "warning");
  };

  const openEvaluate = () => {
    const f = sheet.cells.get(key(active.r, active.c))?.f;
    if (!f) return notify(tl("Formel auswerten"), tl("Die aktive Zelle enthält keine Formel."), "warning");
    setEvalCell({ r: active.r, c: active.c, f });
  };

  const openTextToColumns = () => {
    if (sel.c1 !== sel.c2) return notify(tl("Text in Spalten"), tl("Es kann jeweils nur eine Spalte konvertiert werden. Markieren Sie Zellen in einer Spalte."), "warning");
    const u = usedRange(sheet);
    const r2 = Math.min(sel.r2, u?.r2 ?? sel.r1);
    setTtc({ r1: sel.r1, r2: Math.max(sel.r1, r2), c: sel.c1 });
  };
  const ttcLines = useMemo(() => (ttc ? Array.from({ length: ttc.r2 - ttc.r1 + 1 }, (_, i) => displayText(book, values, si, ttc.r1 + i, ttc.c)) : []), [ttc, book, values, si]);
  const applyTextToColumns = (o: SplitOptions, dest: string): string | null => {
    if (!ttc) return null;
    const at = parseA1(dest.replace(/\$/g, "").trim());
    if (!at) return tl("Ungültiger Zielbezug.");
    const rows = ttcLines.map((l) => splitText(l, o));
    const width = most(rows.map((r) => r.length), 1);
    if (blocked({ r1: at.r, c1: at.c, r2: at.r + rows.length - 1, c2: at.c + width - 1 })) return null;
    const updates = rows.flatMap((parts, i) =>
      Array.from({ length: width }, (_, j) => {
        const r = at.r + i;
        const c = at.c + j;
        const old = sheet.cells.get(key(r, c));
        const parsed = parseInput(parts[j] ?? "");
        return { r, c, cell: parsed.v === null && !old?.s ? null : { v: parsed.v ?? undefined, s: old?.s } };
      }),
    );
    setBook((b) => setCells(b, b.active, updates));
    setTtc(null);
    return null;
  };

  /** Ctrl+E: fill the active column from the pattern of the typed examples. */
  function runFlashFill() {
    const c = active.c;
    const region = currentRegion(sheet, active.r, Math.max(0, c - 1));
    const text = (r: number, cc: number) => displayText(book, values, si, r, cc);
    // Source columns: the filled ones of the region beside the target column.
    const srcCols: number[] = [];
    for (let cc = region.c1; cc <= region.c2; cc++) if (cc !== c) srcCols.push(cc);
    if (!srcCols.length) return notify(tl("Blitzvorschau"), tl("Neben der Spalte stehen keine Daten."), "warning");
    const examples: { src: string[]; out: string }[] = [];
    const todo: number[] = [];
    for (let r = region.r1; r <= region.r2; r++) {
      const src = srcCols.map((cc) => text(r, cc));
      if (src.every((x) => !x)) continue;
      const out = text(r, c);
      if (out) examples.push({ src, out });
      else todo.push(r);
    }
    if (!examples.length) return notify(tl("Blitzvorschau"), tl("Geben Sie zuerst ein oder zwei Beispiele für das gewünschte Ergebnis ein."), "warning");
    const rowsSrc = todo.map((r) => srcCols.map((cc) => text(r, cc)));
    // The first example may be a header row ("Name" → "Vorname"): retry without it.
    const result = flashFill(examples.slice(0, 5), rowsSrc) ?? (examples.length > 1 ? flashFill(examples.slice(1, 6), rowsSrc) : null);
    if (!result) return notify(tl("Blitzvorschau"), tl("Es wurde kein Muster erkannt. Geben Sie ein weiteres Beispiel ein."), "warning");
    if (blocked({ r1: least(todo), c1: c, r2: most(todo), c2: c })) return;
    setBook((b) => setCells(b, b.active, todo.map((r, i) => ({ r, c, cell: result[i] ? { v: result[i], s: sheet.cells.get(key(r, c))?.s } : null }))));
    notify(tl("Blitzvorschau: {0} {1} ausgefüllt", todo.length, todo.length === 1 ? "Zelle" : "Zellen"));
  }

  const virtualTarget = (x: number, y: number) => ({ getBoundingClientRect: () => ({ x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect });

  return (
    <div className={s.root}>
      <SuiteHeader appName={tlc("app", "Tabellen")} logo="/sheets.svg" center={<DocumentTitle name={withoutExt(name)} dirty={dirty} path={path} autoSave={autoSave} />} />
      <RecoveryBar app="sheets" canRestore={!dirty && !path} onRestore={restore} />
      <div style={{ padding: "0 0 8px" }}>
        <SheetsRibbon
          tab={tab}
          onTab={setTab}
          style={activeStyle}
          merged={!!mergeAt(sheet, active.r, active.c)}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          showGrid={sheet.showGrid}
          freeze={{ rows: sheet.freezeRows, cols: sheet.freezeCols }}
          zoom={zoom}
          onFile={() => setBackstage("open")}
          onUndo={undo}
          onRedo={redo}
          onClipboard={(a) => (a === "paste" ? paste(null) : copy(null, a === "cut"))}
          onStyle={(patch) => applyStyle((st) => ({ ...st, ...patch }))}
          onToggle={toggle}
          onFontSize={fontSize}
          onBorder={setBorder}
          onMerge={merge}
          onIndent={(d) => applyStyle((st) => ({ ...st, indent: Math.max(0, (st.indent ?? 0) + d) || undefined, hAlign: st.hAlign ?? "left" }))}
          onNumFmt={(code) => applyStyle((st) => ({ ...st, numFmt: code ?? undefined }))}
          onDecimals={(d) => {
            const sample = cellValue(active.r, active.c);
            applyStyle((st) => ({ ...st, numFmt: changeDecimals(st.numFmt, d, typeof sample === "number" ? sample : 0) }));
          }}
          onInsert={insertAxis}
          onDelete={deleteAxis}
          onAutoSum={autoSum}
          onFill={fill}
          onClear={(what) => {
            const ranges = selRanges(selection).map(effective);
            const all = (x: Book, i: number) => ranges.reduce((acc, r) => clearRange(acc, i, r, what), x);
            setBook((b) => grouped(all(b, b.active), all));
          }}
          onSort={sort}
          onFind={() => setFind({ query: "" })}
          onFunction={insertFunction}
          onRecalc={() => recalcNow()}
          onFreeze={freeze}
          onGrid={() => setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, showGrid: !sh.showGrid })))}
          onZoom={(z) => setZoom(Math.round(z * 100) / 100)}
          recording={recording}
          onMacros={() => setMacrosOpen({ id: null })}
          onRecord={() => (recording ? stopRecording() : startRecording(tl("Aufzeichnung{0}", loadMacros("sheets").length + 1)))}
          onDate={insertNow}
          onDedupe={dedupe}
          onChart={insertChart}
          onImage={insertImage}
          onExtra={extraAction}
          extras={{
            painter: !!painterStyle,
            view: sheetView,
            headings,
            formulaBar,
            calcManual,
            watch: !!watches,
            names: book.names.filter((n) => n.sheet === undefined || n.sheet === si).map((n) => n.name),
            hiddenSheets: book.sheets.map((x, index) => ({ index, name: x.name, hidden: x.hidden })).filter((x) => x.hidden),
            rotation: activeStyle.rotation ?? 0,
          }}
          commentsOpen={commentsOpen}
          queries={(book.queries ?? []).map((q) => q.name)}
          objectKind={selObject?.type}
          filterOn={!!sheet.autoFilter}
          onFilter={toggleFilter}
          onFilterClear={() => setBook((b) => applyFilter(withSheet(b, b.active, (sh) => (sh.autoFilter ? { ...sh, autoFilter: { ...sh.autoFilter, columns: [] } } : sh)), b.active, values))}
          onFilterReapply={() => setBook((b) => applyFilter(b, b.active, values))}
          onCond={condAction}
          onNames={() => setNamesOpen(true)}
          onDefineName={() => setNameEdit({ initial: null })}
          chart={selObject?.chart ?? null}
          objectSelected={!!selObject}
          onChartPatch={patchChart}
          onChartTitle={() => setChartText("title")}
          onChartData={() => setChartText("data")}
          onChartSwap={swapChart}
          onDeleteObject={deleteObject}
          onValidation={() => setValidationOpen(true)}
          onPivot={() => openPivot()}
          onSparkline={setSparkKind}
          table={activeTable}
          onInsertTable={openTableDialog}
          onTableOption={tableOption}
          onTableTotals={(on) => activeTable && setBook((b) => setTotalsRow(b, si, activeTable.name, on))}
          onTableRename={(name) => {
            if (!activeTable) return;
            const r = renameTable(book, si, activeTable.name, name);
            if (typeof r === "string") notify(tl("Tabellenname"), r, "error");
            else setBook(r);
          }}
          onTableResize={() => activeTable && setTableDialog({ mode: "resize", range: rangeName(activeTable.range) })}
          onTableConvert={() => activeTable && setBook((b) => convertToRange(b, si, activeTable.name))}
          onWhatIf={setWhatIf}
          onSolver={() => setWhatIf("solver")}
          hasNote={!!noteAt(active.r, active.c)}
          notesShown={notesShown}
          onNote={onNote}
          sheetProtected={!!sheet.protection}
          bookProtected={!!book.protectStructure}
          cellLocked={activeStyle.locked !== false}
          formulaHidden={!!activeStyle.hideFormula}
          onProtectSheet={toggleProtect}
          onProtectBook={() => setBook((b) => ({ ...b, protectStructure: !b.protectStructure }))}
          a11yOpen={a11yOpen}
          onA11y={() => setA11yOpen((v) => !v)}
          onCellLock={toggleCellFlag}
          onLink={openLinkDialog}
          onGroup={group}
          page={pageOf(sheet)}
          onPage={patchPage}
          onPageDialog={setPageDialog}
          onPrintArea={setPrintArea}
          onPageBreak={pageBreak}
          showFormulas={showFormulas}
          hasArrows={arrows.length > 0}
          onTrace={trace}
          onShowFormulas={() => setShowFormulas((x) => !x)}
          onErrorCheck={errorCheck}
          onEvaluate={openEvaluate}
          onTextToColumns={openTextToColumns}
          onFlashFill={runFlashFill}
          onOutlineClear={() => !blocked() && setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, rowLevels: new Map(), colLevels: new Map() })))}
        />
      </div>
      <div className={s.work}>
        {a11yOpen && <AccessibilityPane issues={a11yIssues} onClose={() => setA11yOpen(false)} onRefresh={() => setA11yTick((n) => n + 1)} />}
        <AltTextDialog
          open={!!altFor}
          initial={altFor?.alt ?? ""}
          onClose={() => setAltFor(null)}
          onSave={(alt) => {
            const t = altFor;
            setAltFor(null);
            if (t) setBook((b) => withSheet(b, t.sheet, (sh) => ({ ...sh, objects: sh.objects.map((o) => (o.id === t.id ? { ...o, alt } : o)) })));
          }}
        />
        <div className="nx-fbar" style={formulaBar ? undefined : { display: "none" }}>
          <Input
            className="nx-namebox"
            size="small"
            value={nameText}
            onFocus={(e) => (setNameBox(e.target.value), e.target.select())}
            onChange={(_, d) => setNameBox(d.value)}
            onBlur={() => setNameBox(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                goTo((e.target as HTMLInputElement).value);
              }
              if (e.key === "Escape") (setNameBox(null), grid.current?.focus());
            }}
          />
          <Tooltip content={tl("Abbrechen")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} disabled={!editing} onClick={cancel} />
          </Tooltip>
          <Tooltip content={tl("Eingeben")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Checkmark16Regular />} disabled={!editing} onClick={() => commit(null)} />
          </Tooltip>
          <Text style={{ fontStyle: "italic", fontFamily: "Cambria, Georgia, serif", fontWeight: 600, padding: "0 4px", color: tokens.colorNeutralForeground3 }}>{tl("fx")}</Text>
          <textarea
            ref={fxInput}
            className="nx-fx-input"
            style={spillAnchor !== undefined ? { color: tokens.colorNeutralForeground4 } : undefined}
            rows={1}
            spellCheck={false}
            value={fxText}
            onFocus={() => {
              setFxFocused(true);
              if (!editing) {
                const t = cellEditText(active.r, active.c);
                setEditing({ r: active.r, c: active.c, text: t, mode: "edit" });
                setCaret(t.length);
              }
            }}
            onChange={(e) => {
              if (!editing) setEditing({ r: active.r, c: active.c, text: e.target.value, mode: "edit" });
              else editTextChange(e.target.value, e.target.selectionStart);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onBlur={() => setFxFocused(false)}
            onKeyDown={(e) => {
              if (onAssistKey(e)) return;
              if (e.key === "Enter" && !e.altKey) {
                e.preventDefault();
                commit([1, 0]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancel();
              } else if (e.key === "Tab") {
                e.preventDefault();
                commit([0, 1]);
              }
            }}
          />
          {fxFocused && assist && <div style={{ position: "absolute", left: fxInput.current?.offsetLeft ?? 0, top: "100%", zIndex: 30 }}>{assist}</div>}
        </div>
        <div className={s.gridWrap} ref={gridWrap} data-frame={si} data-moves="fade">
          {watches && (
            <WatchPane
              items={watches}
              sheetName={(i) => book.sheets[i]?.name ?? "?"}
              text={(w) => displayText(book, values, w.sheet, w.r, w.c)}
              formula={(w) => {
                const f = book.sheets[w.sheet]?.cells.get(key(w.r, w.c))?.f;
                return f ? "=" + toDisplayFormula(f) : "";
              }}
              onAdd={() => {
                const r = effective(sel);
                const add: Watch[] = [];
                for (let x = r.r1; x <= Math.min(r.r2, r.r1 + 50); x++) for (let y = r.c1; y <= Math.min(r.c2, r.c1 + 20); y++) add.push({ sheet: si, r: x, c: y });
                setWatches((w) => [...(w ?? []), ...add.filter((a) => !(w ?? []).some((b) => b.sheet === a.sheet && b.r === a.r && b.c === a.c))]);
              }}
              onRemove={(i) => setWatches((w) => (w ?? []).filter((_, j) => j !== i))}
              onGo={(w) => {
                if (w.sheet !== si) setBookState((b) => ({ ...b, active: w.sheet }));
                setSelection(one(w.r, w.c));
                grid.current?.scrollTo(w.r, w.c);
              }}
              onClose={() => setWatches(null)}
            />
          )}
          {sheetView === "layout" && (
            <PageLayoutView
              book={book}
              values={values}
              si={si}
              zoom={zoom}
              ctx={{ sheet: sheet.name, file: name, now: new Date() }}
              active={active}
              onSelect={(r, c) => setSelection(one(r, c))}
              onEdit={(r, c) => {
                pendingEdit.current = true;
                setSelection(one(r, c));
                setSheetView("normal");
              }}
              onHeaderFooter={() => setPageDialog("hf")}
            />
          )}
          <Grid
            hidden={sheetView === "layout"}
            headings={headings}
            pageBreaks={pageBreaks}
            ref={grid}
            book={book}
            values={values}
            sheet={si}
            selection={selection}
            onSelection={(x) => {
              setSelection(x);
              setNameBox(null);
            }}
            editing={editing && document.activeElement !== fxInput.current ? editing : editing}
            onEditText={editTextChange}
            assist={fxFocused ? null : assist}
            onAssistKey={onAssistKey}
            caret={caret}
            onStartEdit={startEdit}
            onCommit={commit}
            onCancel={cancel}
            pointMode={pointMode}
            onPoint={onPoint}
            onResize={(axis, index, size) =>
              setBook((b) =>
                withSheet(b, b.active, (sh) => {
                  const r = axis === "col" ? sel : sel;
                  const many = axis === "col" ? r.r1 === 0 && r.r2 >= MAX_ROWS - 1 && index >= r.c1 && index <= r.c2 : r.c1 === 0 && r.c2 >= MAX_COLS - 1 && index >= r.r1 && index <= r.r2;
                  const idx = many ? Array.from({ length: (axis === "col" ? r.c2 - r.c1 : r.r2 - r.r1) + 1 }, (_, i) => (axis === "col" ? r.c1 : r.r1) + i) : [index];
                  const map = new Map(axis === "col" ? sh.cols : sh.rows);
                  for (const i of idx) map.set(i, size);
                  return axis === "col" ? { ...sh, cols: map } : { ...sh, rows: map };
                }),
              )
            }
            onAutoFit={autoFit}
            onFill={(src, dest) => setBook((b) => fillSeries(b, b.active, src, dest, values))}
            onKey={onKey}
            onCopy={(e) => copy(e, false)}
            onCut={(e) => copy(e, true)}
            onPaste={paste}
            onContextMenu={(x, y) => setMenu({ x, y })}
            zoom={zoom}
            copyRect={clip && clip.block.source.sheet === si ? clip.block.source.rect : null}
            cond={cond}
            selectedObject={selectedObject}
            onSelectObject={(id) => {
              setSelectedObject(id);
              if (id && sheet.objects.some((o) => o.id === id && o.type !== "image")) setTab("object");
            }}
            onObjectAnchor={(id, anchor) => patchObject(id, (o) => ({ ...o, anchor }))}
            onObjectOpen={(id) => {
              const o = sheet.objects.find((x) => x.id === id);
              if (o?.type === "chart") setChartText("title");
              else if (o?.type === "shape") (setSelectedObject(id), setTimeout(() => extraAction("formatObject")));
            }}
            chartData={(c) => resolveChart(book, values, si, c)}
            onFilterButton={(col, at, table) => setFilterPop({ col, x: at.left, y: at.bottom + 2, table })}
            sparks={sparks}
            listButton={inTotals || (!!activeRule && activeRule.kind === "list" && !activeRule.hideDropdown)}
            onListButton={(at) => {
              if (inTotals && activeTable) {
                const col = active.c - activeTable.range.c1;
                return setListPop({ x: at.left, y: at.bottom + 2, items: TOTALS_FUNCTIONS.map((f) => f.label), onPick: (label) => setBook((b) => setTotalsFunction(b, si, activeTable.name, col, TOTALS_FUNCTIONS.find((f) => f.label === label)?.id ?? "none")) });
              }
              if (activeRule) setListPop({ x: at.left, y: at.bottom + 2, items: validationList(book, values, si, activeRule) });
            }}
            prompt={activeRule?.prompt || activeRule?.promptTitle ? { title: activeRule.promptTitle, text: activeRule.prompt } : null}
            notesShown={notesShown}
            onOpenLink={openLink}
            onOutline={outline}
            arrows={arrows}
            showFormulas={showFormulas}
            checkbox={sheet.checkboxes?.length ? (r, c) => isCheckbox(sheet.checkboxes, r, c) : undefined}
            onToggleCheckbox={toggleCheckbox}
            renderObject={(o) =>
              o.shape ? (
                <ShapeBody shape={o.shape} z={zoom} />
              ) : o.slicer ? (
                <SlicerBody book={book} values={values} si={si} slicer={o.slicer} onSelect={(t) => slicerPick(o.slicer!, t)} />
              ) : null
            }
          />
          {commentsOpen && (
            <CommentsPane
              threads={sheet.threads ?? []}
              active={active}
              author={userName}
              cellName={(r, c) => a1(r, c)}
              onSelect={(t) => setSelection(one(t.r, t.c))}
              onChange={(threads) => setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, threads })))}
              onClose={() => setCommentsOpen(false)}
            />
          )}
          {loading && (
            <div className={s.loading} data-surface="veil">
              <Spinner label={tl("Arbeitsmappe wird geöffnet…")} />
            </div>
          )}
        </div>
        <div className="nx-tabs" data-list="sheets" data-moves="quiet" data-mark="::after" onDoubleClick={(e) => e.target === e.currentTarget && insertAxis("sheet")}>
          {book.sheets.map((sh, i) =>
            sh.hidden ? null :
            renaming?.index === i ? (
              <input
                key={i}
                className="nx-tab-input"
                data-row={tabIds[i]}
                autoFocus
                value={renaming.name}
                onChange={(e) => setRenaming({ index: i, name: e.target.value })}
                onBlur={() => {
                  const n = renaming.name.trim().replace(/[\\/?*[\]:]/g, "").slice(0, 31);
                  if (n && n !== sh.name && !book.sheets.some((x, j) => j !== i && x.name.toLowerCase() === n.toLowerCase())) setBook((b) => renameSheet(b, i, n));
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
              />
            ) : (
              <button
                key={i}
                data-row={tabIds[i]}
                data-on={i === si || undefined}
                className={`nx-tab ${i === si ? "nx-tab-active" : ""} ${sheetGroup.length > 1 && sheetGroup.includes(i) ? "nx-tab-grouped" : ""}`}
                style={sh.tabColor ? ({ "--tab": sh.tabColor } as CSSProperties) : undefined}
                onClick={(e) => {
                  if (editing && pointMode) return;
                  if (editing) commit(null);
                  if (e.ctrlKey || e.metaKey) {
                    // Ctrl+click groups sheets (edits go to all of them).
                    const base = sheetGroup.length ? sheetGroup : [si];
                    const next = base.includes(i) ? base.filter((x) => x !== i) : [...base, i];
                    setSheetGroup(next.length > 1 ? next : []);
                    if (!next.includes(si) && next.length) setBookState((b) => ({ ...b, active: next[0] }));
                    return;
                  }
                  if (e.shiftKey) {
                    const lo = Math.min(si, i);
                    const hi = Math.max(si, i);
                    setSheetGroup(Array.from({ length: hi - lo + 1 }, (_, k) => lo + k).filter((k) => !book.sheets[k].hidden));
                    return;
                  }
                  setSheetGroup([]);
                  setBookState((b) => ({ ...b, active: i }));
                  setSelection(one(0, 0));
                }}
                onDoubleClick={() => setRenaming({ index: i, name: sh.name })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabMenu({ x: e.clientX, y: e.clientY, index: i });
                }}
              >
                {sh.name}
              </button>
            ),
          )}
          <Tooltip content={tl("Neues Blatt")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Add16Regular />} aria-label={tl("Neues Blatt")} title={tl("Neues Blatt")} onClick={() => insertAxis("sheet")} style={{ alignSelf: "center" }} />
          </Tooltip>
        </div>
        {find && (
          <div className={s.find} data-surface="card">
            <Input
              autoFocus
              size="small"
              placeholder={tl("Suchen")}
              value={find.query}
              onChange={(_, d) => setFind({ query: d.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") findNext(find.query, e.shiftKey ? -1 : 1);
                if (e.key === "Escape") (setFind(null), grid.current?.focus());
              }}
            />
            <Button size="small" appearance="subtle" icon={<ArrowUp16Regular />} onClick={() => findNext(find.query, -1)} />
            <Button size="small" appearance="subtle" icon={<ArrowDown16Regular />} onClick={() => findNext(find.query, 1)} />
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={() => (setFind(null), grid.current?.focus())} />
          </div>
        )}
      </div>
      <MacroDialog
        open={!!macrosOpen}
        app="sheets"
        initialId={macrosOpen?.id}
        template={SHEET_MACRO_TEMPLATE}
        reference={SHEET_MACRO_REFERENCE}
        onRun={runMacro}
        onRecord={startRecording}
        onClose={() => setMacrosOpen(null)}
      />
      <StatusBar>
        {recording && (
          <Button size="small" appearance="transparent" icon={<RecordStop24Regular style={{ color: tokens.colorPaletteRedForeground1, fontSize: 16 }} />} onClick={stopRecording} style={{ minWidth: 0, padding: 0, fontSize: 12 }}>
            {tl("Aufzeichnung läuft – beenden")}
          </Button>
        )}
        <span>{editing ? (pointMode ? tl("Zeigen") : editing.mode === "edit" ? tl("Bearbeiten") : tl("Eingeben")) : tl("Bereit")}</span>
        {warnings.length > 0 && (
          <Button size="small" appearance="transparent" onClick={() => setBackstage("info")} style={{ minWidth: 0, padding: 0, fontSize: 12 }}>
            {tl("⚠ Kompatibilitätshinweise")}
          </Button>
        )}
        <span className={s.zoom}>
          {stats && (
            <span style={{ marginRight: 16, display: "flex", gap: 16 }}>
              {stats.n > 0 && <span>{tl("Mittelwert:")} {fmtNum(stats.avg)}</span>}
              <span>{tl("Anzahl:")} {stats.count}</span>
              {stats.n > 0 && <span>{tl("Summe:")} {fmtNum(stats.sum)}</span>}
            </span>
          )}
          <Slider size="small" min={30} max={300} value={Math.round(zoom * 100)} onChange={(_, d) => setZoom(d.value / 100)} style={{ width: 120, minWidth: 0 }} />
          <Button size="small" appearance="transparent" style={{ minWidth: 44, padding: 0, fontSize: 12 }} onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)} %
          </Button>
          <ZoomResetButton disabled={zoom === 1} onClick={() => setZoom(1)} />
        </span>
      </StatusBar>

      {/* Excel ribbon parity dialogs */}
      {xDialog === "rowHeight" && (
        <TextDialog
          open
          title={tl("Zeilenhöhe")}
          label={tl("Zeilenhöhe (Punkt):")}
          initial={String(Math.round(((sheet.rows.get(sel.r1) ?? DEFAULT_ROW) * 0.75) * 10) / 10).replace(".", ",")}
          onClose={() => setXDialog(null)}
          onApply={(v) => {
            const pt = Number(v.replace(",", "."));
            if (!(pt > 0 && pt <= 409)) return;
            const r = effective(sel);
            setBook((b) => withSheet(b, b.active, (sh) => {
              const rows = new Map(sh.rows);
              for (let x = r.r1; x <= Math.min(r.r2, r.r1 + 10000); x++) rows.set(x, Math.round(pt / 0.75));
              return { ...sh, rows };
            }));
          }}
        />
      )}
      {xDialog === "colWidth" && (
        <TextDialog
          open
          title={tl("Spaltenbreite")}
          label={tl("Spaltenbreite (Zeichen):")}
          initial={String(Math.round((((sheet.cols.get(sel.c1) ?? DEFAULT_COL) - 5) / 7) * 100) / 100).replace(".", ",")}
          onClose={() => setXDialog(null)}
          onApply={(v) => {
            const ch = Number(v.replace(",", "."));
            if (!(ch >= 0 && ch <= 255)) return;
            const r = effective(sel);
            setBook((b) => withSheet(b, b.active, (sh) => {
              const cols = new Map(sh.cols);
              for (let x = r.c1; x <= Math.min(r.c2, r.c1 + 1000); x++) cols.set(x, Math.round(ch * 7 + 5));
              return { ...sh, cols };
            }));
          }}
        />
      )}
      <MoveCopyDialog
        open={xDialog === "moveCopy"}
        sheets={book.sheets.map((x) => x.name)}
        current={si}
        onClose={() => setXDialog(null)}
        onApply={(before, copyIt) => {
          if (book.protectStructure) return;
          setBook((b) => {
            const sheets = [...b.sheets];
            let moved = sheets[b.active];
            if (copyIt) {
              let n = 2;
              while (sheets.some((x) => x.name.toLowerCase() === `${moved.name} (${n})`.toLowerCase())) n++;
              moved = { ...moved, name: `${moved.name} (${n})` };
            } else sheets.splice(b.active, 1);
            const at = copyIt ? before : before > b.active ? before - 1 : before;
            sheets.splice(Math.min(at, sheets.length), 0, moved);
            return { ...b, sheets, active: Math.min(at, sheets.length - 1) };
          });
        }}
      />
      <GoToDialog
        open={xDialog === "goTo"}
        names={book.names.filter((n) => n.sheet === undefined || n.sheet === si).map((n) => n.name)}
        onClose={() => setXDialog(null)}
        onGo={(ref) => goTo(ref)}
        onSpecial={selectSpecial}
      />
      {xDialog === "customSort" &&
        (() => {
          const rect = listRect();
          return (
            <CustomSortDialog
              open
              headers={headersOf(rect)}
              firstCol={rect.c1}
              onClose={() => setXDialog(null)}
              onApply={(keys, hasHeader) => {
                if (blocked(rect)) return;
                setBook((b) => sortByKeys(b, b.active, rect, keys, hasHeader, values));
                setSelection({ anchor: { r: rect.r1, c: rect.c1 }, focus: { r: rect.r2, c: rect.c2 } });
              }}
            />
          );
        })()}
      <SeriesDialog
        open={xDialog === "fillSeries"}
        byRows={sel.r1 === sel.r2}
        onClose={() => setXDialog(null)}
        onApply={(o) => {
          const r = effective(sel);
          if (blocked(r)) return;
          const single = r.r1 === r.r2 && r.c1 === r.c2;
          const updates: { r: number; c: number; cell: SCell | null }[] = [];
          const lines = o.byRows ? Array.from({ length: r.r2 - r.r1 + 1 }, (_, i) => r.r1 + i) : Array.from({ length: r.c2 - r.c1 + 1 }, (_, i) => r.c1 + i);
          for (const line of lines) {
            const start = cellValue(o.byRows ? line : r.r1, o.byRows ? r.c1 : line);
            if (typeof start !== "number") continue;
            const count = single ? (o.stop === null ? 1 : 10000) : o.byRows ? r.c2 - r.c1 + 1 : r.r2 - r.r1 + 1;
            seriesValues(start, count, o).forEach((v, i) => {
              const rr = o.byRows ? line : r.r1 + i;
              const cc = o.byRows ? r.c1 + i : line;
              updates.push({ r: rr, c: cc, cell: { v, s: sheet.cells.get(key(rr, cc))?.s ?? sheet.cells.get(key(o.byRows ? line : r.r1, o.byRows ? r.c1 : line))?.s } });
            });
          }
          if (updates.length) setBook((b) => setCells(b, b.active, updates));
        }}
      />
      <CreateNamesDialog
        open={xDialog === "createNames"}
        onClose={() => setXDialog(null)}
        onApply={(w) => {
          const list = namesFromSelection(sheet.name, effective(sel), w, cellValue).filter((n) => validName(n.name) && !book.names.some((x) => x.name.toLowerCase() === n.name.toLowerCase()));
          if (!list.length) return notify(tl("Namen erstellen"), tl("Es wurden keine gültigen neuen Namen gefunden."), "info");
          setBook((b) => ({ ...b, names: [...b.names, ...list] }));
          notify(tl("Namen erstellen"), tl("{0} Namen erstellt.", list.length), "success");
        }}
      />
      <AdvancedFilterDialog
        open={xDialog === "advancedFilter"}
        list={(() => {
          const r = listRect();
          return `${colName(r.c1)}${r.r1 + 1}:${colName(r.c2)}${r.r2 + 1}`;
        })()}
        onClose={() => setXDialog(null)}
        onApply={({ list, criteria, copyTo, unique }) => {
          const rows = advancedMatches(list, criteria, cellValue, unique);
          if (copyTo) {
            const updates: { r: number; c: number; cell: SCell | null }[] = [];
            [list.r1, ...rows].forEach((row, i) => {
              for (let c = list.c1; c <= list.c2; c++) {
                const v = cellValue(row, c);
                const s0 = sheet.cells.get(key(row, c))?.s;
                updates.push({ r: copyTo.r + i, c: copyTo.c + c - list.c1, cell: v === null && !s0 ? null : isError(v) ? { e: v.error, s: s0 } : { v: v ?? undefined, s: s0 } });
              }
            });
            setBook((b) => setCells(b, b.active, updates));
          } else {
            const keep = new Set(rows);
            setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, hiddenRows: new Set([...[...sh.hiddenRows].filter((x) => x <= list.r1 || x > list.r2), ...Array.from({ length: list.r2 - list.r1 }, (_, i) => list.r1 + 1 + i).filter((x) => !keep.has(x))]) })));
          }
          notify(tl("Spezialfilter"), tl("{0} von {1} Datensätzen gefunden.", rows.length, list.r2 - list.r1), "info");
        }}
      />
      {xDialog === "subtotal" &&
        (() => {
          const rect = listRect();
          return (
            <SubtotalDialog
              open
              headers={headersOf(rect)}
              firstCol={rect.c1}
              onClose={() => setXDialog(null)}
              onRemove={() => setBook((b) => removeSubtotals(b, b.active, rect))}
              onApply={({ groupCol, fn, cols, replace }) => {
                if (blocked() || !cols.length) return;
                setBook((b) => {
                  let x = replace ? removeSubtotals(b, b.active, rect) : b;
                  const region = currentRegion(x.sheets[x.active], rect.r1, rect.c1);
                  const vals = calculate(x);
                  const valueOf = (r: number, c: number): Scalar => {
                    const cell = x.sheets[x.active].cells.get(key(r, c));
                    return cell?.f ? (vals[x.active]?.get(key(r, c)) ?? null) : cell?.e ? { error: cell.e } : (cell?.v ?? null);
                  };
                  x = addSubtotals(x, x.active, region, groupCol, fn, cols, valueOf).book;
                  return x;
                });
              }}
            />
          );
        })()}
      {xDialog === "forecast" && (
        <TextDialog
          open
          title={tl("Prognoseblatt erstellen")}
          label={tl("Prognoseende: Anzahl weiterer Schritte")}
          initial="12"
          onClose={() => setXDialog(null)}
          onApply={(v) => {
            const n = Math.max(1, Math.min(1000, Math.round(Number(v) || 12)));
            const rect = listRect();
            const made = forecastSheet(book, si, rect, n, cellValue);
            if (!made) return notify(tl("Prognoseblatt"), tl("Markieren Sie eine Zeitachse (Datum oder Zahl, gleichmäßige Schritte) und eine Wertespalte daneben."), "warning");
            const vals = calculate(made.book);
            const chart = forecastChart(made.book, vals, made.sheet, made.rows, 4);
            const next = withSheet(made.book, made.sheet, (sh) => ({ ...sh, objects: [{ id: newObjectId(), type: "chart", anchor: { col: 6, row: 1, dx: 0, dy: 0, w: 560, h: 320 }, chart: { ...chart, title: tl("Prognose") } }] }));
            setBook(() => next);
            setSelection(one(0, 0));
          }}
        />
      )}
      <StatsDialog open={xDialog === "stats"} stats={xDialog === "stats" ? workbookStats(book, si) : []} onClose={() => setXDialog(null)} />
      <IconsDialog
        open={xDialog === "icons"}
        color={COLOR}
        onClose={() => setXDialog(null)}
        onInsert={(names, color) => {
          setXDialog(null);
          void (async () => {
            for (const n of names) {
              const src = await iconPng(n, color, 256);
              if (src) addPicture(src, 96, 96, n);
            }
          })();
        }}
      />
      {xDialog === "wordart" && (
        <FieldsDialog
          open
          title={tl("WordArt")}
          fields={[{ label: tl("Text"), initial: tl("Hier steht Ihr Text") }]}
          onClose={() => setXDialog(null)}
          onApply={([t]) => {
            if (!t.trim()) return;
            addTextShape(t, { size: 40, bold: true, color: "#2f5597", align: "center" }, Math.max(160, t.length * 30), 80);
          }}
        />
      )}
      {xDialog === "signature" && (
        <FieldsDialog
          open
          title={tl("Signaturzeile")}
          fields={[{ label: tl("Vorgeschlagener Unterzeichner"), initial: book.author }, { label: tl("Titel des Unterzeichners") }]}
          onClose={() => setXDialog(null)}
          onApply={([n, t]) => {
            // Signature line: an "X", the line to sign on, name and title below.
            const lines = ["X ________________________________", n, t].filter((x) => x?.trim());
            addTextShape(lines.join("\n"), { size: 12, color: "#000000", align: "left" }, 300, 22 + lines.length * 20);
          }}
        />
      )}
      <SheetSpellingDialog
        open={xDialog === "spelling"}
        cells={() => [...sheet.cells].filter(([, c]) => typeof c.v === "string" && !c.f).map(([k, c]) => ({ ...unkey(k), text: c.v as string }))}
        onGo={(r, c) => (setSelection(one(r, c)), grid.current?.scrollTo(r, c))}
        onReplace={(r, c, from, to, all) => {
          const re = new RegExp(`(?<![\\p{L}])${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "gu");
          setBook((b) => {
            const sh = b.sheets[b.active];
            const updates: { r: number; c: number; cell: SCell | null }[] = [];
            for (const [k, cell] of sh.cells) {
              if (typeof cell.v !== "string" || cell.f) continue;
              const p = unkey(k);
              if (!all && (p.r !== r || p.c !== c)) continue;
              const v = cell.v.replace(re, () => to);
              if (v !== cell.v) updates.push({ r: p.r, c: p.c, cell: { ...cell, v } });
            }
            return setCells(b, b.active, updates);
          });
        }}
        onClose={() => setXDialog(null)}
      />
      <Menu open={!!menu} onOpenChange={(_, d) => !d.open && setMenu(null)} positioning={{ target: menu ? virtualTarget(menu.x, menu.y) : undefined, position: "below", align: "start" }}>
        <MenuPopover>
          <MenuList>
            <MenuItem onClick={() => copy(null, true)}>{tl("Ausschneiden")}</MenuItem>
            <MenuItem onClick={() => copy(null, false)}>{tl("Kopieren")}</MenuItem>
            <MenuItem onClick={() => paste(null)}>{tlc("paste", "Einfügen")}</MenuItem>
            <MenuDivider />
            <MenuItem onClick={() => insertAxis("rows")}>{tl("Zeilen einfügen")}</MenuItem>
            <MenuItem onClick={() => insertAxis("cols")}>{tl("Spalten einfügen")}</MenuItem>
            <MenuItem onClick={() => deleteAxis("rows")}>{tl("Zeilen löschen")}</MenuItem>
            <MenuItem onClick={() => deleteAxis("cols")}>{tl("Spalten löschen")}</MenuItem>
            <MenuDivider />
            <MenuItem onClick={() => !blocked(effective(sel)) && setBook((b) => clearRange(b, b.active, effective(sel), "contents"))}>{tl("Inhalte löschen")}</MenuItem>
            <MenuItem onClick={() => sort(true)}>{tl("Sortieren A bis Z")}</MenuItem>
            <MenuItem onClick={() => sort(false)}>{tl("Sortieren Z bis A")}</MenuItem>
            <MenuDivider />
            <MenuItem
              onClick={() =>
                setBook((b) =>
                  withSheet(b, b.active, (sh) =>
                    sel.r1 === 0 && sel.r2 >= MAX_ROWS - 1
                      ? { ...sh, hiddenCols: new Set([...sh.hiddenCols, ...Array.from({ length: sel.c2 - sel.c1 + 1 }, (_, i) => sel.c1 + i)]) }
                      : { ...sh, hiddenRows: new Set([...sh.hiddenRows, ...Array.from({ length: Math.min(10000, sel.r2 - sel.r1 + 1) }, (_, i) => sel.r1 + i)]) },
                  ),
                )
              }
            >
              {tl("Ausblenden")}
            </MenuItem>
            <MenuItem
              onClick={() =>
                setBook((b) =>
                  withSheet(b, b.active, (sh) => ({
                    ...sh,
                    hiddenRows: new Set([...sh.hiddenRows].filter((r) => r < sel.r1 - 1 || r > sel.r2 + 1)),
                    hiddenCols: new Set([...sh.hiddenCols].filter((c) => c < sel.c1 - 1 || c > sel.c2 + 1)),
                  })),
                )
              }
            >
              {tl("Einblenden")}
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>

      <Menu open={!!tabMenu} onOpenChange={(_, d) => !d.open && setTabMenu(null)} positioning={{ target: tabMenu ? virtualTarget(tabMenu.x, tabMenu.y) : undefined, position: "above", align: "start" }}>
        <MenuPopover>
          <MenuList>
            <MenuItem disabled={!!book.protectStructure} onClick={() => tabMenu && setRenaming({ index: tabMenu.index, name: book.sheets[tabMenu.index].name })}>{tl("Umbenennen")}</MenuItem>
            <MenuItem disabled={!!book.protectStructure} onClick={() => tabMenu && setSheetHidden(tabMenu.index, true)}>{tl("Ausblenden")}</MenuItem>
            {book.sheets.some((x) => x.hidden) && (
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <MenuItem disabled={!!book.protectStructure}>{tl("Einblenden")}</MenuItem>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    {book.sheets.map((x, i) =>
                      x.hidden ? (
                        <MenuItem key={i} onClick={() => setSheetHidden(i, false)}>
                          {x.name}
                        </MenuItem>
                      ) : null,
                    )}
                  </MenuList>
                </MenuPopover>
              </Menu>
            )}
            <MenuItem
              onClick={() =>
                tabMenu &&
                setBook((b) => {
                  const src = b.sheets[tabMenu.index];
                  let n = 2;
                  while (b.sheets.some((x) => x.name.toLowerCase() === `${src.name} (${n})`.toLowerCase())) n++;
                  const copySheet = { ...src, name: `${src.name} (${n})` };
                  const sheets = [...b.sheets];
                  sheets.splice(tabMenu.index + 1, 0, copySheet);
                  return { ...b, sheets, active: tabMenu.index + 1 };
                })
              }
            >
              {tl("Duplizieren")}
            </MenuItem>
            <MenuItem
              disabled={!tabMenu || tabMenu.index === 0}
              onClick={() =>
                tabMenu &&
                setBook((b) => {
                  const sheets = [...b.sheets];
                  const [x] = sheets.splice(tabMenu.index, 1);
                  sheets.splice(tabMenu.index - 1, 0, x);
                  return { ...b, sheets, active: tabMenu.index - 1 };
                })
              }
            >
              {tl("Nach links verschieben")}
            </MenuItem>
            <MenuItem
              disabled={!tabMenu || tabMenu.index >= book.sheets.length - 1}
              onClick={() =>
                tabMenu &&
                setBook((b) => {
                  const sheets = [...b.sheets];
                  const [x] = sheets.splice(tabMenu.index, 1);
                  sheets.splice(tabMenu.index + 1, 0, x);
                  return { ...b, sheets, active: tabMenu.index + 1 };
                })
              }
            >
              {tl("Nach rechts verschieben")}
            </MenuItem>
            <MenuDivider />
            <MenuItem
              disabled={book.sheets.length <= 1}
              onClick={() => tabMenu && setBook((b) => ({ ...b, sheets: b.sheets.filter((_, i) => i !== tabMenu.index), active: Math.max(0, Math.min(b.active, b.sheets.length - 2)) }))}
            >
              {tl("Löschen")}
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>

      {backstage && (
        <Backstage
          protection={{ password, onChange: (pw) => (setPassword(pw), setSavedBook((b) => ({ ...b }))) }}
          app="sheets"
          color={COLOR}
          initialPage={backstage}
          onClose={() => setBackstage(null)}
          onNew={() => (setBackstage(null), void openTemplateWindow("sheets", "blank"))}
          templates={templateList}
          onTemplate={(id) => {
            // An untouched window takes the template itself.
            if (!path && !dirty) {
              const b = buildSheetTemplate(id);
              if (b) startFrom(b);
              setBackstage(null);
            } else void openTemplateWindow("sheets", id);
          }}
          onOpen={(p) => void open(p)}
          onSave={() => (setBackstage(null), void save())}
          onSaveAs={() => (setBackstage(null), void saveAs())}
          path={path}
          suggestedName={withoutExt(name)}
          onSaveToPath={async (target) => {
            await saveTo(target);
            setBackstage(null);
          }}
          onPrint={() => print()}
          printSupport={{ run: runPrint, optionsKey: String(si) }}
          onExportPdf={isTauri ? () => void exportPdf() : undefined}
          info={
            <DocumentInfo
              app="sheets"
              dirty={dirty}
              path={path}
              title={book.title}
              author={book.author}
              onChange={(title, author) => setBook((b) => ({ ...b, title, author }))}
              warnings={warnings}
              stats={<Text>{book.sheets.length === 1 ? tl("1 Blatt") : tl("{0} Blätter", book.sheets.length)} · {book.sheets.reduce((n, x) => n + x.cells.size, 0).toLocaleString(LOCALE)} {tl("Zellen")}</Text>}
            />
          }
        />
      )}
      {unsaved.dialog}
      {filterPop && sheetFilters(sheet).some((f) => f.table === filterPop.table) && (
        <FilterMenu
          key={`${si}:${filterPop.col}`}
          x={filterPop.x}
          y={filterPop.y}
          values={filterValues(book, values, si, filterPop.col, filterPop.table)}
          selected={sheetFilters(sheet).find((f) => f.table === filterPop.table)?.columns.find((x) => x.col === filterPop.col)?.values ?? null}
          onSort={(asc) => (sortFilterColumn(filterPop.col, asc, filterPop.table), setFilterPop(null))}
          onApply={(v) => (setFilterColumn(filterPop.col, v, filterPop.table), setFilterPop(null), grid.current?.focus())}
          onClose={() => setFilterPop(null)}
        />
      )}
      <ValidationDialog open={validationOpen} initial={selValidation} range={rangeName(effective(sel))} onClose={() => setValidationOpen(false)} onApply={applyValidation} />
      <PivotDialog
        open={!!pivot}
        range={pivot ? rangeName(pivot.rect) : ""}
        headers={pivot ? Array.from({ length: pivot.rect.c2 - pivot.rect.c1 + 1 }, (_, i) => displayText(book, values, si, pivot.rect.r1, pivot.rect.c1 + i) || tl("Spalte {0}", i + 1)) : []}
        numeric={pivot ? Array.from({ length: pivot.rect.c2 - pivot.rect.c1 + 1 }, (_, i) => typeof cellValue(pivot.rect.r1 + 1, pivot.rect.c1 + i) === "number") : []}
        dates={pivot ? Array.from({ length: pivot.rect.c2 - pivot.rect.c1 + 1 }, (_, i) => typeof cellValue(pivot.rect.r1 + 1, pivot.rect.c1 + i) === "number" && isDateFormat(book.styles[sheet.cells.get(key(pivot.rect.r1 + 1, pivot.rect.c1 + i))?.s ?? 0]?.numFmt)) : []}
        itemsOf={(c, group) => (pivot ? pivotItems(book, values, si, pivot.rect, pivot.rect.c1 + c, group) : [])}
        onClose={() => setPivot(null)}
        onApply={createPivot}
      />
      <FindReplaceDialog open={extraDialog === "find" || extraDialog === "replace"} initialReplace={extraDialog === "replace"} onClose={() => setExtraDialog(null)} onFind={findWith} onReplace={replaceOne} onReplaceAll={replaceAll} />
      <NumberFormatDialog open={extraDialog === "numberFormat"} code={activeStyle.numFmt ?? null} sample={cellValue(active.r, active.c)} onClose={() => setExtraDialog(null)} onApply={(code) => applyStyle((st) => ({ ...st, numFmt: code ?? undefined }))} />
      <ConsolidateDialog open={extraDialog === "consolidate"} selection={`${sheet.name}!${rangeName(effective(sel))}`} onClose={() => setExtraDialog(null)} onRun={runConsolidate} />
      <SheetViewsDialog
        open={extraDialog === "views"}
        views={(sheet.views ?? []).filter((v) => v.name !== tl("Standard"))}
        onClose={() => setExtraDialog(null)}
        onSave={saveView}
        onActivate={activateView}
        onDelete={(n) => setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, views: (sh.views ?? []).filter((v) => v.name !== n) })))}
      />
      <SlicerDialog
        open={extraDialog === "slicer" || extraDialog === "timeline"}
        sources={[
          ...sheet.tables.map((t) => ({ name: t.name, label: t.name, columns: t.columns })),
          ...(sheet.autoFilter ? [{ name: "", label: tl("Filterbereich {0}", rangeName(sheet.autoFilter.range)), columns: Array.from({ length: sheet.autoFilter.range.c2 - sheet.autoFilter.range.c1 + 1 }, (_, i) => ({ name: displayText(book, values, si, sheet.autoFilter!.range.r1, sheet.autoFilter!.range.c1 + i) })).filter((c) => c.name) }] : []),
        ]}
        timeline={extraDialog === "timeline"} onClose={() => setExtraDialog(null)} onInsert={(t, cols) => insertSlicers(t, cols, extraDialog === "timeline")} />
      <TextDialog
        open={extraDialog === "slicerCaption"}
        title={tl("Datenschnitteinstellungen")}
        label={tl("Beschriftung")}
        initial={selObject?.slicer?.caption ?? selObject?.slicer?.column ?? ""}
        onClose={() => setExtraDialog(null)}
        onApply={(caption) => selObject?.slicer && patchObject(selObject.id, (o) => ({ ...o, slicer: { ...o.slicer!, caption: caption.trim() || undefined } }))}
      />
      <ShapeDialog open={!!shapeEdit} initial={shapeEdit?.attrs ?? null} onClose={() => setShapeEdit(null)} onApply={applyShape} />
      <QueryDialog
        open={!!queryDialog}
        initial={queryDialog?.initial ?? null}
        onClose={() => setQueryDialog(null)}
        onLoad={loadQuery}
        pickFile={async (kind) => {
          if (!isTauri) return null;
          if (kind === "workbook") return pickOpenPath("sheets");
          const { open: pick } = await import("@tauri-apps/plugin-dialog");
          const r = await pick({ multiple: false, filters: kind === "json" ? [{ name: "JSON", extensions: ["json"] }] : [{ name: tl("Text/CSV"), extensions: ["csv", "tsv", "txt"] }] });
          return typeof r === "string" ? r : null;
        }}
      />
      <GoalSeekDialog open={whatIf === "goal"} target={a1(active.r, active.c)} onClose={() => setWhatIf(null)} onRun={runGoalSeek} />
      <DataTableDialog open={whatIf === "table"} onClose={() => setWhatIf(null)} onApply={applyDataTable} />
      <ScenarioManager open={whatIf === "scenario"} scenarios={sheet.scenarios} selectionRef={rangeName(effective(sel))} describe={scenarioCells} onClose={() => setWhatIf(null)} onSave={saveScenario} onDelete={(sc) => setBook((b) => withSheet(b, si, (sh) => ({ ...sh, scenarios: sh.scenarios.filter((x) => x !== sc) })))} onShow={showScenario} onSummary={scenarioSummary} />
      {whatIf === "solver" && <SolverDialog open initial={solverForm()} onClose={(f) => (saveSolverForm(f), setWhatIf(null))} onSolve={runSolver} />}
      <ResultDialog open={!!whatIfResult} title={whatIfResult?.title ?? ""} message={whatIfResult?.message ?? ""} details={whatIfResult?.details} onKeep={() => setWhatIfResult(null)} onRestore={() => (whatIfResult && setBook(whatIfResult.restore), setWhatIfResult(null))} />
      <TableDialog open={!!tableDialog} title={tableDialog?.mode === "resize" ? tl("Tabellengröße ändern") : tl("Tabelle erstellen")} resize={tableDialog?.mode === "resize"} range={tableDialog?.range ?? ""} onClose={() => setTableDialog(null)} onApply={applyTableDialog} />
      <SparklineDialog kind={sparkKind} {...sparkDefaults()} onClose={() => setSparkKind(null)} onApply={createSparklines} />
      {listPop && (
        <Menu open onOpenChange={(_, d) => !d.open && setListPop(null)} positioning={{ target: virtualTarget(listPop.x, listPop.y), position: "below", align: "start" }}>
          <MenuPopover>
            <MenuList style={{ maxHeight: 300, overflowY: "auto" }}>
              {listPop.items.length === 0 ? <MenuItem disabled>{tl("Keine Einträge")}</MenuItem> : listPop.items.map((it) => <MenuItem key={it} onClick={() => pickFromList(it)}>{it}</MenuItem>)}
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
      <CondDialog kind={condDialog} range={rangeName(effective(sel))} onClose={() => setCondDialog(null)} onApply={addRule} />
      <RulesDialog open={rulesOpen} formats={sheet.condFormats} onClose={() => setRulesOpen(false)} onDelete={deleteRule} />
      <NameManager
        open={namesOpen && !nameEdit}
        names={book.names.filter((n) => !n.hidden)}
        sheets={book.sheets.map((x) => x.name)}
        onClose={() => setNamesOpen(false)}
        onNew={() => setNameEdit({ initial: null })}
        onEdit={(n) => setNameEdit({ initial: n })}
        onDelete={(n) => setBook((b) => ({ ...b, names: b.names.filter((x) => x !== n) }))}
        valueOf={nameValue}
      />
      <PageSetupDialog open={!!pageDialog} tab={pageDialog ?? "page"} initial={sheet.page} sheetName={sheet.name} fileName={name} onClose={() => setPageDialog(null)} onApply={(pg) => (setBook((b) => withSheet(b, b.active, (sh) => ({ ...sh, page: pg }))), setPageDialog(null))} />
      <TextToColumnsDialog open={!!ttc} lines={ttcLines} destination={ttc ? a1(ttc.r1, ttc.c) : "A1"} onClose={() => setTtc(null)} onApply={applyTextToColumns} />
      <EvaluateDialog open={!!evalCell} cell={evalCell ? a1(evalCell.r, evalCell.c) : ""} formula={evalCell?.f ?? ""} step={(expr) => (evalCell ? evaluateStep(book, values, si, evalCell.r, evalCell.c, expr) : { expr, done: true })} onClose={() => setEvalCell(null)} />
      <NoteDialog open={!!noteDialog} cell={noteDialog ? a1(noteDialog.r, noteDialog.c) : ""} text={noteDialog ? (noteAt(noteDialog.r, noteDialog.c)?.text ?? "") : ""} author={noteDialog ? (noteAt(noteDialog.r, noteDialog.c)?.author ?? book.author) : ""} onClose={() => setNoteDialog(null)} onSave={saveNote} />
      <LinkDialog open={!!linkDialog} initial={linkDialog?.form ?? linkForm("", "", undefined, [])} sheets={book.sheets.map((x) => x.name)} editing={!!linkDialog?.editing} onClose={() => setLinkDialog(null)} onApply={applyLink} onRemove={removeLink} />
      <ProtectDialog open={protectDialog === "protect"} onClose={() => setProtectDialog(null)} onProtect={(pw, allow) => void protectSheet(pw, allow)} />
      <UnprotectDialog open={protectDialog === "unprotect"} onClose={() => setProtectDialog(null)} onUnprotect={unprotect} />
      <NameDialog open={!!nameEdit} initial={nameEdit?.initial ?? null} defaultRef={selRef()} sheets={book.sheets.map((x) => x.name)} existing={book.names} onClose={() => setNameEdit(null)} onSave={saveName} />
      <TextDialog
        open={chartText !== null && !!selObject?.chart}
        title={chartText === "title" ? tl("Diagrammtitel") : tl("Diagrammdaten auswählen")}
        label={chartText === "title" ? tl("Titel (leer = kein Titel)") : tl("Diagrammdatenbereich")}
        initial={chartText === "title" ? selObject?.chart?.title ?? "" : selObject?.chart ? `=${chartRange(selObject.chart)}` : ""}
        onClose={() => setChartText(null)}
        onApply={(v) => {
          if (!selObject?.chart) return;
          if (chartText === "title") return patchChart({ title: v.trim() || undefined });
          const t = v.trim().replace(/^=/, "");
          const m = t.match(/^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/);
          const target = m ? book.sheets.findIndex((x) => x.name.toLowerCase() === (m[1]?.replace(/''/g, "'") ?? m[2]).toLowerCase()) : si;
          const rect = parseRange((m ? m[3] : t).replace(/\$/g, ""));
          if (!rect || target < 0) return notify(tl("Ungültiger Bereich"), v, "warning");
          const rebuilt = chartFromRange(book, values, target, rect, selObject.chart.kind);
          patchChart({ series: rebuilt.series });
        }}
      />
      {printing &&
        createPortal(
          <PrintSheet book={book} values={values} si={si} />,
          document.body,
        )}
    </div>
  );
}


const sheetPages = (sh: SheetState) => printPages(sh, (c) => sh.cols.get(c) ?? DEFAULT_COL, (r) => sh.rows.get(r) ?? DEFAULT_ROW);

/** Printed pages of a sheet: print area, titles, breaks, scaling, gridlines and headings. */
function PrintSheet({ book, values, si }: { book: Book; values: CalcResult; si: number }) {
  const sh = book.sheets[si];
  const pg = pageOf(sh);
  // Height inside the page margins: vertical centring needs a page-high box (0.5 mm less, so it never spills onto a new page).
  const printableMm = paperMm(pg)[1] - (pg.marginTop + pg.marginBottom) * 10;
  const colW = (c: number) => sh.cols.get(c) ?? DEFAULT_COL;
  const rowH = (r: number) => sh.rows.get(r) ?? DEFAULT_ROW;
  const { pages, scale, titleRows, titleCols } = sheetPages(sh);
  const vals = values[si];
  const cond = condFormatting(book, values, si);
  const td = (r: number, c: number) => <PrintCell key={c} book={book} vals={vals} si={si} r={r} c={c} colW={colW} rowH={rowH} cond={cond} />;
  return (
    <div className={`nx-print-root ${pg.gridlines ? "grid" : ""}`}>
      {pages.map((page, i) => {
        const rows = [...titleRows.filter((r) => r < page.rows[0]), ...page.rows];
        const cols = [...titleCols.filter((c) => c < page.cols[0]), ...page.cols];
        return (
          <div key={i} className="nx-print-page" style={{ zoom: scale, display: "flex", flexDirection: "column", alignItems: pg.centerH ? "center" : "flex-start", justifyContent: pg.centerV ? "center" : "flex-start", height: pg.centerV ? `${(printableMm - 0.5) / scale}mm` : undefined }}>
            <div style={{ position: "relative" }}>
            <table style={{ tableLayout: "fixed" }}>
              <tbody>
                {pg.headings && (
                  <tr className="nx-print-head">
                    <td />
                    {cols.map((c) => (
                      <td key={c}>{colName(c)}</td>
                    ))}
                  </tr>
                )}
                {rows.map((r) => (
                  <tr key={r}>
                    {pg.headings && <td className="nx-print-head">{r + 1}</td>}
                    {cols.map((c) => td(r, c))}
                  </tr>
                ))}
              </tbody>
            </table>
            <PageObjects book={book} values={values} si={si} cols={cols} rows={rows} colW={colW} rowH={rowH} headings={pg.headings} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
