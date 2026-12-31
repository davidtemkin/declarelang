<!-- nav: Theme settings -->
<!-- part: Appendix -->

# Theme settings

Every setting the base `Theme` declares, grouped as the theme groups them: what the theme answers
to, then color, type, size and shape, then each control's own settings. [Paint and themes](declare-docs:guide:paint-and-themes)
shows how to use them; this page is the list to look a setting up in.

<!-- theme-settings:begin -->

Generated from `library/themes/theme.declare` by `tools/internal/doc/theme-appendix.mjs`. A default
in braces is derived from other settings, so it follows them in every mode. Each preset sets its own
values for many of these; `npx declare-help <Preset>` lists a preset's, and `npx declare-help Theme`
gives each setting's type.

### Inputs: what the theme answers to

| Setting | What it is | Default |
|---|---|---|
| `appearance` | Light or dark: the app chooses (AppearanceSwitch sets it) | `"light"` |
| `compactWidth` | Narrower than this is a phone: touch sizing, and an app's phone arrangement | `600` |
| `touch` | Sized for a finger: the app is narrow, or the device is touch-first | `{ app.width < compactWidth \|\|…` |
| `contrast` | The person's contrast setting | `{ app.accessibilitySettings.in…` |
| `reduceMotion` | The person's reduce-motion setting | `{ app.accessibilitySettings.re…` |
| `textScale` | The person's text size: 1 unless the app follows the system's (see Text size above) | `1` |
| `textSize` | The app's own text size, times the person's: 1.2 for a fifth larger (a region's, through adjusted()) | `1` |
| `controlSize` | The size of controls in this part of the app: set it with adjusted() | `"regular"` |

### Color

| Setting | What it is | Default |
|---|---|---|
| `accent` | The accent, in light mode | `#2E6FE0` |
| `accentDark` | The accent in dark mode: the preset's designed partner, else the same color | `{ accent }` |
| `presetAccent` | The accent the preset's designed colors belong to | `#2E6FE0` |
| `colorBackground` | The window behind everything | `#F4F6FA` |
| `colorSurface` | Cards, fields, menus, sheets | `#FFFFFF` |
| `colorSurfaceRaised` | A surface above another: menus, dialogs, popovers | `{ colorSurface }` |
| `colorLine` | Hairlines, dividers, the edges of cards, menus and panes | `#DBE1E9` |
| `colorControlStroke` | The edge of a control: a check box, a radio button, a switch's track, a field | `{ colorLine }` |
| `colorText` | Body text | `#1B2733` |
| `colorTextMuted` | Secondary text | `#596570` |
| `colorTextFaint` | Tertiary and disabled text | `#AAB4BE` |
| `colorAccent` | Primary buttons, selection, focus | `{ accent }` |
| `colorAccentHovered` | The accent under the pointer | `{ Color.mix(colorAccent, 0x000…` |
| `colorAccentPressed` | The accent while pressed | `{ Color.mix(colorAccent, 0x000…` |
| `colorAccentText` | Text on an accent fill | `{ readableOn(colorAccent) }` |
| `colorLink` | Link text | `{ accented(0x2062D6, Color.mix…` |
| `colorControl` | A control's resting fill | `#E7EBF1` |
| `colorControlHovered` | A control under the pointer | `{ Color.mix(colorControl, colo…` |
| `colorControlPressed` | A control while pressed | `{ Color.mix(colorControl, colo…` |
| `colorControlSelected` | A selected row, segment or item | `{ Color.mix(colorSurface, colo…` |
| `colorTrack` | A slider's or switch's track | `{ colorControl }` |
| `colorSuccess` | Success: saved, done, healthy | `#1F8A4C` |
| `colorWarning` | A warning: needs attention, not yet an error | `#B4690E` |
| `colorError` | Errors and destructive actions | `#C23528` |
| `colorScrim` | The dimming behind a dialog or sheet | `#10151B` |
| `colorSurfaceInverse` | A surface dark on light (light on dark): tooltips, toasts | `{ colorText }` |
| `colorTextInverse` | Text on that surface | `{ colorBackground }` |
| `opacityScrim` | How strongly the scrim dims | `0.32` |
| `opacityDisabled` | A disabled control's opacity | `0.45` |
| `disabledVeilPiece` | A piece (a ThemePiece class) drawn over a disabled control's label; the label only fades when null | `null` |

### Type

| Setting | What it is | Default |
|---|---|---|
| `typeFamily` | The interface face | `"system-ui, -apple-system, Seg…` |
| `typeLabelRise` | How far above its middle a control's label sits: half a pixel for a bitmap face, which then lands on whole ones | `0` |
| `typeSystemFamily` | The face of what the system draws (controls, menus, dialogs, window titles) and of titles and headings | `{ typeFamily }` |
| `typeCaptionFamily` | Captions: a bitmap face exists at one size, so the small role may need its own | `{ typeFamily }` |
| `typeTitleSize` | Page titles | `{ scaledFont(touch ? 22 : 20) }` |
| `typeHeadingSize` | Dialog titles and section headings | `{ scaledFont(touch ? 17 : 15) }` |
| `typeBodySize` | Body text, and the text in controls, menus and grids | `{ scaledFont(touch ? 17 : 13) }` |
| `typeLabelSize` | Small labels: shortcuts in menus, grid headers, tooltips | `{ scaledFont(touch ? 15 : 12) }` |
| `typeCaptionSize` | Captions and footnotes | `{ scaledFont(touch ? 12 : 11) }` |
| `typeTitleWeight` | Page titles | `bold` |
| `typeHeadingWeight` | Headings: grid headers, a window's or dialog's title | `semibold` |
| `typeBodyWeight` | Body text | `regular` |
| `typeLabelWeight` | Labels in controls: buttons, segments, toolbars | `medium` |
| `typeCaptionWeight` | Captions | `regular` |
| `typeLineHeight` | A line's height as a multiple of its text size | `1.35` |

### Size

| Setting | What it is | Default |
|---|---|---|
| `sizeControlPadding` | Added to a text line to make a control | `{ touch ? _bySize(5, 11, 21) :…` |
| `sizeControlHeight` | Every control in a row: 24, 30, 36; on touch 28, 34, 44 | `{ Math.round(typeBodySize * ty…` |
| `sizeRowHeight` | Every row in a list, menu, grid or table; 44 on touch | `{ scaledLength(touch ? 44 : 28…` |
| `sizeTouchTarget` | The least a pressable thing measures on touch: a finger's; none with a pointer | `{ touch ? 44 : 0 }` |

### Space

| Setting | What it is | Default |
|---|---|---|
| `spaceXS` | An icon to its label | `4` |
| `spaceS` | Inside a control; a label to its field | `8` |
| `spaceM` | Between controls in a group | `12` |
| `spaceL` | Between groups | `16` |
| `spaceXL` | Between sections | `24` |

### Radius

| Setting | What it is | Default |
|---|---|---|
| `radiusS` | Small parts: tooltips, grid cells | `4` |
| `radiusM` | Controls | `7` |
| `radiusL` | Popovers and toasts | `12` |
| `radiusPill` | A track's, bar's or switch's corners; half its height when null | `null` |

### Shadow

| Setting | What it is | Default |
|---|---|---|
| `shadowLow` | The first step of elevation: what rests just above the page — a card, a handle, a toast | `Shadow(0, 6, 24, #00000040)` |
| `shadowMid` | The second: what is lifted over the content — a popover, a card picked up | `Shadow(0, 10, 32, #00000033)` |
| `shadowHigh` | The top: what floats over everything — a menu, a dialog | `Shadow(0, 10, 40, #00000038)` |
| `shadowDrag` | What is being dragged | `Shadow(0, 4, 14, #00000038)` |

### Motion

| Setting | What it is | Default |
|---|---|---|
| `motionSnappyDuration` | A control's part moving to where a choice puts it (a segment's pill, a carousel's page), in ms, as felt | `390` |
| `motionSnappyBounce` | And how far it overshoots: 0 not at all | `0.07` |
| `motionGentleDuration` | A section opening or closing (an accordion, a disclosure, a tree row) and its mark turning, in ms, as felt | `424` |
| `motionGentleBounce` | And how far it overshoots: 0 not at all | `0.12` |

### Focus

| Setting | What it is | Default |
|---|---|---|
| `focusRingStyle` | The ring at rest on the focused control, travelling between controls, both, or off | `"both"` |
| `focusRingWidth` | The ring's width | `3` |
| `focusRingInnerWidth` | A second, inner band, when above 0 | `0` |
| `focusRingGap` | The space between the control and its ring; below 0, inside it | `0` |
| `focusRingStrokeStyle` | The ring drawn whole, as a square rectangle of alternate pixels (Windows), or as open-bracket sights | `"solid"` |
| `focusRingColor` | The ring's color | `{ colorAccent }` |
| `focusRingInnerColor` | The inner band's color | `{ colorSurface }` |

### Press

| Setting | What it is | Default |
|---|---|---|
| `pressStyle` | How a control answers a press: its fill darkens, or a ripple spreads from the press | `"fill"` |

### Components: accordion

| Setting | What it is | Default |
|---|---|---|
| `accordionFontSize` | A section header's text | `{ typeBodySize + 1 }` |
| `accordionHeaderFill` | A section header's fill; none by default | `null` |
| `accordionOpenFill` | A section header's fill while open or under the pointer | `{ colorControlSelected }` |
| `accordionHeaderHeight` | A section header's height | `{ sizeControlHeight + 4 }` |
| `accordionHeaderPiece` | A piece that draws a section header, its mark too (a SegmentFace class, on while open) | `null` |
| `accordionHeaderTextColor` | A section header's text; the text color for its fill when null | `null` |
| `accordionHeaderWeight` | A section header's weight; semibold open and medium shut when null | `null` |
| `accordionBodyFill` | An open section's ground; none by default | `null` |
| `accordionBodyStrokeColor` | An open section's edge; none by default | `null` |

### Components: appearance switch

| Setting | What it is | Default |
|---|---|---|
| `appearanceSwitchSize` | The light and dark toggle, a square | `{ sizeControlHeight }` |

### Components: button

| Setting | What it is | Default |
|---|---|---|
| `buttonHeight` | A button | `{ sizeControlHeight }` |
| `buttonPaddingX` | The room at either side of a button's label | `16` |
| `buttonMenuStyle` | A button with a menu: its label and a chevron (two, up and down, on one that shows the menu's choice), or a pop-up (its label at the start, the face's own mark) | `"chevron"` |
| `buttonMenuPlacement` | The menu of a button that shows its choice: below it; over it, the chosen item on the label; or in its place, as wide as the button too | `"below"` |
| `buttonCornerRadius` | Its corners; large values make pills | `{ radiusM }` |
| `buttonLabelWeight` | Its label's weight | `{ typeLabelWeight }` |
| `buttonFill` | A button that is not the primary one, a little darker under the pointer; colorControl when null | `null` |
| `buttonStrokeColor` | Its outline; none in flat themes | `null` |
| `buttonDestructiveTextColor` | A destructive button's label: the error color, or the text's where a platform did not mark them | `{ colorError }` |
| `buttonFacePiece` | A piece that draws the button's face (a ButtonFace class); the library's when null | `null` |
| `buttonFaceTextColor` | A label over a theme's own face, default or not | `{ colorText }` |
| `buttonFacePressedTextColor` | And while it is pressed (a classic face inverts) | `{ buttonFaceTextColor }` |
| `buttonFacePrimaryTextColor` | A primary button's label on the face; the face's label color when null | `null` |

### Components: month calendar (MonthCalendar, and DatePicker's popover)

| Setting | What it is | Default |
|---|---|---|
| `monthCalendarDaySize` | A day in a month calendar, square | `{ sizeControlHeight + 2 }` |
| `monthCalendarDayCornerRadius` | A day's corners: round | `{ monthCalendarDaySize / 2 }` |
| `monthCalendarSelectedFill` | The chosen day | `{ colorAccent }` |
| `monthCalendarSelectedTextColor` | The chosen day's number | `{ colorAccentText }` |
| `monthCalendarWeekdayFill` | A band behind the weekday initials | `null` |
| `monthCalendarWeekdayTextColor` | The weekday initials | `{ colorTextMuted }` |
| `monthCalendarSelectedStyle` | The chosen day: filled, or ringed in the accent with its number in the accent | `"fill"` |
| `monthCalendarTodayFill` | Today filled in this, its number in the accent's text color; a ring when null | `null` |

### Components: card

| Setting | What it is | Default |
|---|---|---|
| `cardStrokeColor` | A card's edge; none when null | `{ colorLine }` |

### Components: checkbox and radio

| Setting | What it is | Default |
|---|---|---|
| `checkboxSize` | A checkbox's box: 20; 24 on touch | `{ sizeControlHeight - 10 }` |
| `checkboxCornerRadius` | Its corners | `{ Math.min(radiusS, checkboxSi…` |
| `checkboxMarkPiece` | A piece that draws the box and its mark (a CheckMark class); the library's when null | `null` |
| `radioSize` | A radio button's circle | `{ checkboxSize - 2 }` |
| `checkboxLabelGap` | A check box's or radio button's box to its label | `8` |
| `radioMarkPiece` | A piece that draws the circle and its dot (a RadioMark class); the library's when null | `null` |

### Components: combobox

| Setting | What it is | Default |
|---|---|---|
| `comboboxHeight` | A combobox and a date picker | `{ sizeControlHeight }` |
| `comboboxDropButtonPiece` | A piece for the button that opens a combo box or date picker (a ComboboxDropButton class); a chevron when null | `null` |
| `comboboxDropButtonWidth` | That button's width, inside the field's right end | `22` |

### Components: dialog

| Setting | What it is | Default |
|---|---|---|
| `dialogWidth` | Its width | `{ scaledLength(420) }` |
| `dialogTitleFontSize` | Its title | `{ typeHeadingSize }` |
| `dialogTitleWeight` | Its title's weight | `{ typeHeadingWeight }` |
| `dialogBodyFontSize` | Its message | `{ typeBodySize }` |
| `dialogBodyTextColor` | Its message | `{ colorTextMuted }` |
| `dialogTextAlign` | The text's alignment | `"start"` |
| `dialogButtonLayout` | Its buttons: at the end, in the middle, sharing the width, stacked, or full-width cells divided by hairlines | `"end"` |
| `dialogDestructivePlacement` | A destructive button (Don't Save) in the row, or set apart at its start | `"inline"` |
| `dialogButtonMinWidth` | The narrowest dialog button | `86` |
| `dialogButtonCornerRadius` | A dialog button's corners | `{ buttonCornerRadius }` |
| `dialogButtonWidthStyle` | Each button as wide as its label, or every one as wide as the widest (the classic Mac's alerts) | `"fit"` |
| `dialogPadding` | The room inside its edge: top, end, bottom, start | `[20, 20, 20, 20]` |
| `dialogIconGap` | An icon at the start to the text | `14` |
| `dialogIconOffsetY` | That icon's top below the text's | `0` |
| `dialogSpacing` | Between its text, its content and its buttons | `12` |
| `dialogButtonGap` | Between its buttons | `10` |
| `dialogButtonOrder` | Where the default button goes; reading and focus order follow | `"affirmativeLast"` |
| `dialogActionStyle` | Its buttons drawn as buttons, or as text | `"button"` |
| `dialogIconPlacement` | Where its icon sits, when it has one | `"none"` |
| `dialogIconPiece` | A piece that draws its icon for each kind (a DialogIcon class); none when null | `null` |
| `dialogIconSize` | The icon's size | `32` |
| `dialogFramePiece` | A piece that draws its edge (a DialogFrame class); the theme's outline when null | `null` |
| `dialogFooterFill` | A band behind its buttons; none by default | `null` |
| `dialogFill` | Its surface | `{ colorSurfaceRaised }` |
| `dialogStrokeColor` | Its edge; none when null | `{ colorLine }` |
| `dialogPlacement` | A third of the way down the screen, as an alert sits, or centered | `"upper"` |
| `dialogCornerRadius` | Its corners | `{ radiusL }` |
| `dialogShadow` | Its shadow | `{ shadowHigh }` |

### Components: disclosure mark (DisclosureMark, and every menu arrow), tree and rows

| Setting | What it is | Default |
|---|---|---|
| `disclosureMarkStyle` | A disclosure mark: a stroked chevron, or a solid triangle | `"stroke"` |
| `disclosureMarkPiece` | A piece for the mark that opens a tree row or a disclosure (a DisclosureMark class); a turning chevron when null | `null` |
| `treeRowHeight` | A tree's row | `{ sizeRowHeight }` |
| `treeIndent` | How far each level of a tree sits inside its parent | `16` |
| `treeSelectionStyle` | The chosen row: the whole row tinted, or its label in the accent | `"row"` |
| `rowSelectionStyle` | A chosen tree or table row filled, or marked with a short accent bar at its start as Windows marks one | `"fill"` |

### Components: gauge

| Setting | What it is | Default |
|---|---|---|
| `gaugeTrackFill` | A gauge's track, translucent so it reads on any ground | `#8E99A640` |
| `gaugeFill` | A gauge's reading, unless the gauge is given its own tint | `{ colorAccent }` |
| `gaugeHeight` | A gauge's bar | `8` |
| `gaugeCornerRadius` | Its corners | `{ radiusM }` |
| `gaugeTrackStrokeColor` | An edge round its track; none when null | `null` |
| `gaugeWarningFill` | The reading past its warning value; unchanged when null | `null` |
| `gaugeCriticalFill` | The reading past its critical value; unchanged when null | `null` |
| `gaugePiece` | A piece that draws a gauge's track and reading (a TrackPiece class, its value 0 to 1); the fills when null | `null` |

### Components: table (Table, and DataGrid)

| Setting | What it is | Default |
|---|---|---|
| `tableRowHeight` | A row: 28; 44 on touch | `{ sizeRowHeight }` |
| `tableHeaderHeight` | The header row | `{ sizeControlHeight }` |
| `tableFontSize` | A cell's text | `{ typeBodySize }` |
| `tableHeaderFontSize` | A header's text | `{ typeLabelSize }` |
| `tableCellCornerRadius` | A selected cell's corners | `{ step(radiusS, -1) }` |
| `tableHeaderPiece` | A piece that draws each column's header (a SegmentFace class, on while sorted by it); the surface and hairlines when null | `null` |
| `tableHeaderTextColor` | A header's text | `{ colorTextMuted }` |
| `tableHeaderWeight` | A header's weight | `{ typeHeadingWeight }` |
| `tableSortMarkColor` | The mark of the column sorted by | `{ colorTextMuted }` |

### Components: menu bar

| Setting | What it is | Default |
|---|---|---|
| `menuBarHeight` | The bar | `{ scaledLength(25) }` |
| `menuBarFill` | The bar's fill; none when null | `null` |
| `menuBarStrokeColor` | A line along its bottom edge; none when null | `null` |
| `menuBarFontSize` | A title in the bar | `{ typeBodySize + 1 }` |
| `menuBarTitlePadding` | The room either side of a title's text | `10` |
| `menuBarTextShadow` | A shadow under each title; none by default | `null` |
| `menuBarFramePiece` | A DialogFrame piece that draws the bar's ground; null: menuBarFill | `null` |
| `menuBarTitleCornerRadius` | An open title's corners | `{ step(radiusS, 2) }` |
| `menuBarTitleInsetY` | An open title's highlight, in from the bar's top and bottom | `4` |
| `menuBarTitleHighlightFill` | An open title's fill | `{ colorControlSelected }` |
| `menuBarTitleHighlightTextColor` | An open title's text; unchanged when null | `null` |
| `menuBarTitleWeight` | A title's weight | `medium` |

### Components: menu

| Setting | What it is | Default |
|---|---|---|
| `menuRowHeight` | An item: 28; 44 on touch | `{ sizeRowHeight }` |
| `menuFontSize` | An item's text | `{ typeBodySize }` |
| `menuKeyFontSize` | A shortcut's text | `{ typeLabelSize }` |
| `menuHeaderFontSize` | A section header's text | `{ typeCaptionSize }` |
| `menuHeaderHeight` | A section title's row | `{ menuHeaderFontSize + 14 }` |
| `menuFill` | The menu's fill | `{ colorSurfaceRaised }` |
| `menuFramePiece` | A piece that draws the menu's ground (a DialogFrame class); its fill and edge when null | `null` |
| `menuBackdrop` | A frosted backdrop behind the menu | `null` |
| `menuCornerRadius` | Its corners | `{ step(radiusM, 1) }` |
| `menuShadow` | Its shadow | `{ shadowHigh }` |
| `menuHighlightFill` | The item under the pointer or keys | `{ accent == presetAccent ? Gra…` |
| `menuHighlightTextColor` | That item's text | `{ colorAccentText }` |
| `menuHighlightCornerRadius` | That item's corners | `{ step(radiusS, 1) }` |
| `menuHighlightInsetY` | That item's highlight, in from its row's top and bottom | `1` |
| `menuHighlightInsetX` | That item's highlight, in from the menu's sides | `5` |
| `menuSelectedFill` | A checked item's fill; none when null | `null` |
| `menuSelectedTextColor` | A checked item's text and check; unchanged when null | `null` |
| `menuSelectedCornerRadius` | A checked item's corners | `{ menuHighlightCornerRadius }` |
| `menuTrailFill` | The item whose submenu is open while the highlight is in the submenu; null keeps it highlighted | `null` |
| `menuOpenStyle` | How a menu comes and goes: at once; or growing out of where it opens, fading, as a phone's does | `{ touch ? "grow" : "none" }` |
| `menuPressStyle` | A press outside an open menu: closes it and goes no further; or goes on to what was pressed too | `"dismiss"` |
| `menuPickBlinkCount` | A picked item's blinks before the menu closes: its highlight off, then on | `0` |
| `menuPickBlinkTime` | Each half of a blink, in milliseconds | `70` |
| `menuPickFadeTime` | Then the menu's fade, in milliseconds, before the pick is delivered; 0: it closes at once | `0` |
| `menuPickFadeStyle` | What fades after a pick: the whole menu, or the picked item alone, the rest gone at once | `"menu"` |
| `menuPressedFill` | An item held down | `{ menuHighlightFill }` |
| `menuPaddingY` | The space above the first item and below the last | `5` |
| `menuGap` | Between a control and the menu it opens below or above it | `4` |
| `menuBarMenuGap` | Between a menu bar and the menus it opens | `4` |
| `menuTextInset` | An item's text from the menu's edge | `17` |
| `menuCheckInset` | A check mark's place from the menu's edge | `7` |
| `menuCheckSize` | Its size | `12` |
| `menuCheckGap` | The room between it and the item's text | `5` |
| `menuCheckPlacement` | A check in a column of its own, or in its item's icon's place, as Material puts it | `"column"` |
| `menuIconSize` | An item's icon | `16` |
| `menuIconGap` | The room between it and the item's text | `10` |
| `menuIconStyle` | The icons items name; a classic Mac's menus are words | `"drawn"` |
| `menuTextInsetY` | How far below the middle of its row an item's text sits | `0` |
| `menuKeyGap` | The least room between an item's text and its shortcut | `26` |
| `menuKeyEndInset` | The shortcut column's end from the menu's edge | `16` |
| `menuKeyAlign` | A shortcut right-aligned, or set as the Mac does: the key in a column of its own, its modifiers before it | `"end"` |
| `menuArrowSize` | The submenu arrow's icon size | `12` |
| `menuArrowEndInset` | The arrow's point from the menu's edge, level with the shortcuts; null: its box 17 in | `{ menuKeyEndInset }` |
| `menuArrowColor` | The arrow, on an item not highlighted | `{ colorTextMuted }` |
| `menuEndInset` | The room after an item's text when it has no key | `18` |
| `menuWidthStyle` | As wide as its widest label plus its widest shortcut, or as its widest single item (the classic Mac's) | `"columns"` |
| `menuMinWidth` | The narrowest menu: on touch, as wide as a finger's | `{ touch ? 220 : 120 }` |
| `menuDividerHeight` | A divider's row | `11` |
| `menuDividerStyle` | A divider: a hairline, or space alone | `"line"` |
| `menuDividerPiece` | A piece (a ThemePiece class) that draws the divider's whole row; the style's when null | `null` |

### Components: popover, sheet, toast

| Setting | What it is | Default |
|---|---|---|
| `popoverFill` | A popover's surface | `{ colorSurfaceRaised }` |
| `popoverCornerRadius` | Its corners | `{ radiusL }` |
| `popoverShadow` | Its shadow | `{ shadowMid }` |
| `popoverStrokeColor` | Its edge | `{ colorLine }` |
| `popoverFramePiece` | A piece that draws its ground (a DialogFrame class); its fill and edge when null | `null` |
| `sheetCornerRadius` | A sheet's corners | `{ step(radiusL, 4) }` |
| `sheetShadow` | A sheet's shadow | `Shadow(0, 8, 40, #00000040)` |
| `sheetStrokeColor` | Its edge; none when null | `null` |
| `sheetFill` | A sheet's surface | `{ colorSurfaceRaised }` |
| `toastFill` | A toast's surface | `{ colorSurfaceInverse }` |
| `toastFramePiece` | A piece that draws its ground (a DialogFrame class); its fill when null | `null` |
| `toastTextColor` | Its text | `{ colorTextInverse }` |
| `toastCornerRadius` | Its corners | `{ radiusL }` |
| `toastFontSize` | Its text size | `{ typeBodySize }` |
| `toastShadow` | Its shadow | `{ shadowLow }` |
| `toastPlacement` | Where it appears | `"bottom"` |

### Components: progress bar

| Setting | What it is | Default |
|---|---|---|
| `progressBarHeight` | A progress bar's track | `8` |
| `progressBarFill` | The bar showing the progress | `{ colorAccent }` |
| `progressBarPiece` | A piece that draws the track and the bar (a TrackPiece class); the fills when null | `null` |

### Components: scroll bar

| Setting | What it is | Default |
|---|---|---|
| `scrollBarPiece` | A piece that draws scroll bars (a ScrollBar class); the platform's when null | `null` |
| `scrollBarWidth` | A scroll bar piece's width | `15` |

### Components: search field

| Setting | What it is | Default |
|---|---|---|
| `searchFieldHeight` | A search field | `{ sizeControlHeight }` |
| `searchFieldPadding` | The space before its text, after the icon | `16` |
| `searchFieldFill` | Its fill | `{ colorSurface }` |
| `searchFieldStroke` | Its outline; none when null | `{ Stroke(1, colorControlStroke…` |
| `searchFieldFocusedStroke` | Its outline while it has the focus; none when null | `{ Stroke(1, colorAccent) }` |
| `searchFieldIconPlacement` | A magnifying glass at the start or the end, or none | `"none"` |
| `searchFieldIconColor` | The glass's color | `{ colorTextMuted }` |

### Components: segmented control (Segmented) and tab bar (TabBar)

| Setting | What it is | Default |
|---|---|---|
| `segmentedHeight` | A segmented control and a stepper | `{ sizeControlHeight }` |
| `segmentedFontSize` | A segment's label | `{ typeBodySize }` |
| `segmentedLabelInset` | The space at either side of a label | `12` |
| `segmentedCornerRadius` | The control's corners | `{ step(radiusM, 1) }` |
| `segmentedTrackFill` | The track a segmented control, a toolbar and a stepper sit in | `{ colorTrack }` |
| `segmentedSelectedFill` | The selected segment | `{ colorSurface }` |
| `segmentedPillInset` | The chosen segment's pill, in from the track's edge; 0 fills it | `2` |
| `segmentedTextColor` | A segment's label while not chosen | `{ colorTextMuted }` |
| `segmentedSelectedTextColor` | The selected segment's text | `{ colorText }` |
| `segmentedDividerColor` | Lines between segments; none when null | `null` |
| `segmentedStyle` | A track with a thumb, outlined buttons, or connected buttons | `"track"` |
| `segmentedGap` | Between connected segments | `2` |
| `segmentedInnerCornerRadius` | A connected segment's corners where it meets another | `8` |
| `tabBarStyle` | A tab bar as a segmented control, or labels over an underline | `"segmented"` |
| `tabBarHeight` | A tab bar | `{ segmentedHeight }` |
| `tabBarWidthStyle` | Tabs all as wide as the widest, or each as its label | `"equal"` |
| `tabBarLabelInset` | The space at either side of a tab's label | `{ segmentedLabelInset }` |
| `tabBarLabelOffsetY` | How much lower a label sits on a tab not chosen | `0` |
| `tabBarUnderlineWidth` | An underline tab bar's line: this wide, centered under the label; the label's width when null | `null` |
| `tabBarFacePiece` | A piece that draws each tab (a SegmentFace class); the tab style's when null | `null` |
| `segmentFacePiece` | A piece that draws each segment of a segmented control; its style's when null | `null` |

### Components: slider (Slider; its track is a progress bar's too)

| Setting | What it is | Default |
|---|---|---|
| `sliderTrackHeight` | The track's thickness | `4` |
| `sliderTrackFill` | A slider's or progress bar's track | `{ colorTrack }` |
| `sliderTrackStrokeColor` | An outline round a slider's or progress bar's track; none when null | `null` |
| `sliderTrackPiece` | A piece that draws the track (a TrackPiece class, its value 0 to 1); the fills when null | `null` |
| `sliderThumbSize` | The thumb: 18; larger on touch | `{ sizeControlHeight - 12 }` |
| `sliderThumbHeight` | The thumb's height, for a thumb taller than it is wide | `{ sliderThumbSize }` |
| `sliderValueFill` | The track from its start to the thumb; unfilled when null | `{ colorAccent }` |
| `sliderThumbFill` | The thumb | `{ colorSurface }` |
| `sliderThumbPiece` | A piece that draws the thumb (a SliderThumb class); the library's when null | `null` |
| `sliderThumbStyle` | The thumb: round, a tall bar (Material's handle), or a dot | `"round"` |
| `sliderThumbBarWidth` | A bar thumb's width | `5` |
| `sliderThumbBarHeight` | A bar thumb's height; the thumb's and 6 when null | `null` |
| `sliderThumbGap` | The track's gap either side of a bar thumb | `5` |

### Components: splitter

| Setting | What it is | Default |
|---|---|---|
| `splitterWidth` | A splitter's strip | `8` |
| `splitterGripPiece` | A piece that draws the strip (a SplitterGrip class); a line when null | `null` |

### Components: stepper

| Setting | What it is | Default |
|---|---|---|
| `stepperStyle` | A stepper: − value + in a row, or a field with spin buttons | `"row"` |
| `spinButtonPiece` | A piece for each spin button (a SpinButton class); chevrons when null | `null` |
| `spinButtonWidth` | The spin buttons' width, beside the field | `16` |
| `spinButtonGap` | The space between the field and its spin buttons | `2` |

### Components: switch

| Setting | What it is | Default |
|---|---|---|
| `switchHeight` | The switch: 24; 28 on touch | `{ sizeControlHeight - 6 }` |
| `switchWidth` | Its width: 44 | `{ Math.round(switchHeight * 1.…` |
| `switchThumbFill` | The thumb | `{ colorSurface }` |
| `switchThumbStrokeColor` | An outline round the thumb; none when null | `null` |
| `switchThumbPiece` | A piece that draws the thumb (a SliderThumb class); the plain thumb when null | `null` |
| `switchTrackFill` | The track while off; the track color when null | `null` |
| `switchTrackOnFill` | The track while on | `{ colorAccent }` |
| `switchTrackPiece` | A piece that draws the track (a TrackPiece class); the fills when null | `null` |
| `switchThumbOffSize` | The thumb while off; smaller, as Material draws it, where a theme says so | `{ switchHeight - 4 }` |
| `switchThumbOnSize` | The thumb while on: the track's height less 4 | `{ switchHeight - 4 }` |
| `switchThumbOffFill` | The thumb while off; the thumb's fill when null | `null` |
| `switchTrackOffStrokeColor` | The track's edge while off; the line color when null | `null` |
| `switchTrackStrokeWidth` | The track's edge, while off | `1` |
| `switchThumbAspect` | The thumb's width to its height: 1 round, more a pill | `1` |

### Components: text input (TextInput, and the box of a Combobox, DatePicker or Stepper)

| Setting | What it is | Default |
|---|---|---|
| `textInputHeight` | A one-line field | `{ sizeControlHeight }` |
| `textInputPadding` | The space inside it at either side | `{ spaceS + 2 }` |
| `textInputCornerRadius` | Its corners | `{ radiusM }` |
| `textInputUnderlineStrokeColor` | The stronger line under an underlined field (`textInputStyle = "underline"`) | `{ colorTextMuted }` |
| `textInputStrokeColor` | A field's edge: a text field's, a combo box's, a date picker's | `{ colorControlStroke }` |
| `textInputPlaceholderColor` | The prompt in an empty field | `{ colorTextMuted }` |
| `textInputStyle` | Its rendition: a box, a line beneath, or an outline its label sits in | `"box"` |
| `textInputStroke` | A field's own edge, one stroke per side (top, right, bottom, left), over the style's: a sunken bevel; the style's when null | `null` |
| `textInputFocusedStroke` | That edge while focused, where the focus ring alone shows focus | `{ textInputStroke }` |

### Components: tooltip

| Setting | What it is | Default |
|---|---|---|
| `tooltipFill` | Its fill | `{ colorSurfaceInverse }` |
| `tooltipTextColor` | Its text | `{ colorTextInverse }` |
| `tooltipFontSize` | Its text size | `{ typeLabelSize }` |
| `tooltipCornerRadius` | Its corners | `{ radiusS }` |
| `tooltipStrokeColor` | Its outline; none when null | `null` |
| `tooltipPlacement` | Where it opens: below its view, above it, or at the pointer | `"below"` |
| `tooltipDelay` | How long the pointer rests before it opens, in milliseconds | `600` |

### Components: window

| Setting | What it is | Default |
|---|---|---|
| `windowControlsPlacement` | The close control's side of the title bar | `"start"` |
| `windowControlsPiece` | A piece that draws the window controls; the library's when null | `null` |
| `windowTitleBarPiece` | A piece that draws the title bar's ground (a WindowTitleBar class); none when null | `null` |
| `windowFramePiece` | A piece that draws a framed window's ground (a WindowFrame class); its surface color when null | `null` |
| `windowTitleBarHeight` | The title bar | `{ scaledLength(36) }` |
| `windowTitleBarStrokeColor` | A line along its bottom edge; none when null | `{ colorLine }` |
| `windowTitleTextColor` | The title | `{ colorText }` |
| `windowInactiveTitleTextColor` | …in a window not in front | `{ windowTitleTextColor }` |
| `windowGripStyle` | A resizable window's corner mark: drawn lines, or none (Aqua's) | `"lines"` |
| `windowGripPiece` | A piece (a ThemePiece class) that draws that corner, 15 square; the style's when null | `null` |
| `windowTitleWeight` | The title's weight | `{ typeHeadingWeight }` |
| `windowTitleAlign` | The title's alignment | `"start"` |
| `windowCornerRadius` | A framed window's corners | `{ step(dialogCornerRadius, 2) }` |
| `windowShadow` | A framed window's shadow | `{ dialogShadow }` |
| `windowInactiveShadow` | …and a window not in front | `{ windowShadow }` |
| `windowControlsSpacing` | Where the piece draws all three controls, close first: the distance between them; null when it draws only close | `null` |

<!-- theme-settings:end -->
