# Rental Gate CRM — Design System Master Specification

> **Canonical Tokens:** See `design-system/rental-gate/tokens.css` (synchronized with `assets/css/style.css`, `assets/css/dashboard.css`, `assets/css/responsive.css`, and `src/index.css`).

**Project:** Rental Gate CRM  
**Architecture:** Hybrid Enterprise CRM (Vanilla JS Core + React 19 / Tailwind CSS v4 / Motion v12 Layer)  
**Design Direction:** Apple Liquid Glass · Specular Optical Depth (L1–L3) · Bento Command Grid · Automotive Operational Clarity · Full Bilingual RTL (`ar`) / LTR (`en`)

---

## 1. Official Brand Color System

| Token | Light Mode | Dark Mode | Role |
|-------|------------|-----------|------|
| `--brand-primary` | `#D91F2B` | `#E12D39` | Royal Red primary CTA, active route, focus indicators |
| `--brand-primary-hover` | `#B81722` | `#D91F2B` | Hover & pressed emphasis |
| `--brand-primary-deep` | `#99131C` | `#B81722` | Gradient anchor & strong borders |
| `--brand-secondary` | `#292929` | `#FFFFFF` | Dark Charcoal structural contrast |
| `--bg-canvas` | `#F3F4F6` | `#0E1015` | Page workspace backdrop |
| `--glass-l1` | `rgba(255,255,255,0.80)` | `rgba(22,24,30,0.80)` | Sidebar dock & topbar floating chrome |
| `--glass-l2` | `rgba(243,244,246,0.78)` | `rgba(32,34,42,0.78)` | Subtle input wells & nested controls |
| `--glass-l3` | `rgba(255,255,255,0.94)` | `rgba(18,20,26,0.92)` | Cards, drawers, modals, elevated popovers |
| `--text-primary` | `#292929` | `#F5F5F6` | Primary headings & data cells (WCAG AA >= 4.5:1) |
| `--text-secondary` | `#4B4B4B` | `#D4D4D8` | Form labels & secondary descriptions |
| `--text-muted` | `#686868` | `#A1A1AA` | Metadata, timestamps, subtitles |
| `--icon-muted` | `#8A8A8A` | `#8A8A8A` | Secondary UI glyphs |

### Semantic Status & Visualization Palette
- **Success / Resolved:** `--accent-emerald` (`#10B981`), `--status-success-*` / `--status-ok-*`
- **Warning / Attention:** `--accent-amber` (`#D97706`), `--status-warning-*` / `--status-warn-*`
- **Danger / Escalated:** `--accent-crimson` (`#D91F2B`), `--status-danger-*`
- **Info / Live Action:** `--accent-sapphire` (`#2563EB`), `--status-info-*`
- **Secondary Series:** `--accent-violet` (`#7C3AED`), `--accent-cyan` (`#06B6D4`)

---

## 2. Typography & Numeric Discipline

- **Arabic UI (`html[dir="rtl"]`):** `'IBM Plex Sans Arabic', 'Plus Jakarta Sans', sans-serif`
- **English UI (`html[dir="ltr"]`):** `'Plus Jakarta Sans', 'IBM Plex Sans Arabic', sans-serif`
- **Monospace & IDs:** `'IBM Plex Mono', monospace`
- **Tabular Figures:** Apply `.tabular-nums` (`font-variant-numeric: tabular-nums`) to every KPI readout, booking ID, price, percentage, timestamp, and timer.
- **Phone Numbers & Handles:** Always isolate with `dir="ltr"` + `unicode-bidi: isolate` (`.cell-phone`).

---

## 3. Spacing, Radii & Elevation Scales

### 4px / 8px Spacing Scale
`--space-1` (`4px`), `--space-2` (`8px`), `--space-3` (`12px`), `--space-4` (`16px`), `--space-5` (`20px`), `--space-6` (`24px`), `--space-8` (`32px`), `--space-10` (`40px`), `--space-12` (`48px`)

### Border Radii
- `--radius-xs`: `8px` (badges, compact tags, small chips)
- `--radius-sm`: `11px` (buttons, inputs, dropdown triggers)
- `--radius-md`: `16px` (KPI cards, inner sections, feed containers)
- `--radius-lg`: `22px` (surface cards, bento panels, floating sidebar, modals)
- `--radius-pill`: `9999px` (toggles, progress tracks)

### Z-Index Layers
- `--z-sticky` (`25`): Sticky top command bar
- `--z-sidebar` (`30`): Floating sidebar dock
- `--z-bulk-bar` (`42`): Bulk selection bar
- `--z-popover` (`65`): Notifications popover
- `--z-drawer` (`75`): Slide-over inspection drawers
- `--z-menu` (`80`): Profile menu
- `--z-modal` (`88`): Dialog modals
- `--z-studio` (`92`): Excel & PDF Document Studios
- `--z-cmd-palette` (`96`): Spotlight Command Palette (`Ctrl+K`)
- `--z-toast` (`99`): Toast notification stack
- `--z-portal` (`1500`): Custom select dropdown & datepicker portals
- `--z-overlay` (`9999`): Global sync loading overlay (React Motion)
- `--z-confirm` (`10050`): Unsaved-changes confirmation modal

---

## 4. Accessibility & Interaction Standards

- **Focus Rings:** Visible `2px solid var(--brand-primary)` with `outline-offset: 2px` (`:focus-visible`) and `--focus-ring` shadow on inputs/triggers.
- **Sticky Header Safe Scroll:** `scroll-padding-top: calc(var(--topbar-height) + 28px)` so focused inputs are never hidden behind the sticky `.topbar`.
- **Keyboard Modals & Drawers:** Focus automatically enters newly opened dialogs, `Tab`/`Shift+Tab` wraps inside active dialogs, `Escape` closes the topmost overlay cleanly, and focus returns to the triggering control upon close.
- **Drag-and-Drop Single-Pointer Parity (WCAG 2.2 AA):** All sortable dashboards, studio columns, and Kanban cards pair pointer drag-and-drop with single-click / keyboard arrows or quick-move controls.
- **Navigation States:** Active route buttons always carry `aria-current="page"`; collapsed sidebar icons expose accessible CSS tooltips via `data-tooltip` on `:hover` and `:focus-visible`.
- **Reduced Motion:** Honors `@media (prefers-reduced-motion: reduce)` in CSS and `<MotionConfig reducedMotion="user">` in React.

---

## 5. Responsive Breakpoints

- **Desktop Wide (`1440px+`):** Full floating sidebar + 4-col hero KPIs + multi-col Bento charts + 3-zone Studios + comfortable table spacing.
- **Laptop / Compact Desktop (`1024px–1340px`):** 2-col hero KPIs, responsive KPI strip, stacked primary chart grids where needed.
- **Tablet (`768px–820px`):** Off-canvas drawer sidebar (`sidebar-overlay`), condensed topbar, cardized mobile fallback for `today` tables.
- **Mobile (`375px–639px`):** 1-col hero KPIs, touch-friendly `>= 40px` primary actions, zero horizontal page overflow (`scrollWidth <= innerWidth`), stacked filter bars.

---

## 6. Enterprise Component Patterns

- **Topbar Breadcrumbs, Spotlight Command Palette & Page Motion:** `#topbar-breadcrumb` contextual hierarchy, `Ctrl+K` / Topbar Spotlight Command Palette (`#rg-cmd-palette-backdrop`), `.page-content.is-entering` entrance transition, `.rg-stagger-in` card stagger (`--motion-stagger`, `--ease-spring`, `--motion-panel: 260ms`), and `.rg-skeleton-shimmer` loading placeholders.
- **Executive Bento Dashboard:** Animated mount KPI count-up, inline micro-sparklines, Tier-2 9-cell `.rg-pulse-ribbon` operational strip, clickable `.rg-smart-alerts-strip` escalation cards, branch load progress bars, and full-width wrapping `.dash-feed-list` activity rows.
- **Compact Smart Filter Toolbar:** `.rg-filter-toolbar-shell` with 1-line primary row + collapsible `.rg-filter-adv-panel` + `.rg-active-chips-row` quick-clear filter chips.
- **Dual-Mode Table / Interactive Kanban Workspaces:** `.rg-view-mode-switch` toggling frosted sticky-header data tables and 4-column drag-and-drop `.rg-kanban-board` pipelines in Assigned Follow-ups (`followups.js`) and Problems (`problems.js`).
- **3-Zone PDF Document Studio & Excel Designer Studio:** Dedicated Liquid Glass studio workspaces featuring left outline/page thumbnails (PDF) or live spreadsheet grid preview (Excel), crisp center paper canvas, and right inspector tabs with templates, presets, undo/redo, and unified export integration.
- **Reservation Lifecycle Timeline & Directory Summary:** 4-stage `.rg-res-timeline` stepper inside reservation detail drawers, 4-card `.rg-cust-exec-kpis` + clickable `.rg-cust-segment-bar` pills in Customers, 4-card `.rg-emp-summary-strip` in Employees, and sticky `.rg-settings-tabs-bar` (`all | general | sync | admin | developer`) in Settings.

---

## 7. Strict Design Anti-Patterns (Forbidden)

1. **Zero Structural Emojis:** Never render Unicode emojis as UI icons; use crisp inline SVG strokes (`1.75–2px`, `currentColor`, `aria-hidden="true"`) or `lucide-react` components.
2. **No Card-Within-Card Nesting:** Dashboard lists (`.dash-feed-list`) and drawer timelines inside `.chart-card` or `.surface-card` use flat rows separated by subtle `1px solid var(--border-hairline)` dividers rather than boxed inner card borders.
3. **Physical Left/Right Directional CSS:** Always use CSS Logical Properties (`inset-inline-start`, `inset-inline-end`, `padding-inline`, `margin-inline`, `text-align: start/end`) so Arabic RTL and English LTR mirror cleanly.
4. **Unscoped Hardcoded Colors in Overlays:** Always pull from CSS design tokens rather than arbitrary gray/blue utility hexes.
