import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Catalog } from '../catalog.js';
import { EMOJI_CATEGORIES } from '../emojiData.js';
import { EMOTICON_CATEGORIES, EMOTICONS } from '../emoticonData.js';
import { loadJsonFile } from '../storage.js';
import { SYMBOL_CATEGORIES, SYMBOLS } from '../symbolData.js';
import { BlurController } from './blurSupport.js';
import { CatalogPickerView } from './catalogPickerView.js';
import { ClipboardView } from './clipboardView.js';
import { QrDialog } from './qrDialog.js';
import { ShortcutsDialog } from './shortcutsDialog.js';
import { TooltipManager } from './tooltip.js';
import { getDigit, getIcon, isReducedMotionEnabled, setStyleClass } from './viewUtils.js';

const N_ = s => s;

const TABS = [
    {
        id: 'clipboard',
        icon: 'board-symbolic.svg',
        labelKey: N_('Clipboard'),
        clearLabelKey: N_('Clear Clipboard History'),
        clearedKey: N_('Cleared unpinned items'),
    },
    {
        id: 'emoji',
        icon: 'face-smile-symbolic',
        labelKey: N_('Emoji'),
        clearLabelKey: N_('Clear Emoji History'),
        clearedKey: N_('Cleared emoji history'),
    },
    {
        id: 'emoticon',
        icon: 'board-emoticons-symbolic.svg',
        labelKey: N_('Emoticons'),
        clearLabelKey: N_('Clear Emoticon History'),
        clearedKey: N_('Cleared emoticon history'),
    },
    {
        id: 'symbol',
        icon: 'board-symbols-symbolic.svg',
        labelKey: N_('Symbols'),
        clearLabelKey: N_('Clear Symbol History'),
        clearedKey: N_('Cleared symbol history'),
    },
];

// Per position: the direction of the edge that resizes the drawer, and the offset it slides in from
const DOCKS = {
    top: { dx: 0, dy: 1, slideX: 0, slideY: -28 },
    bottom: { dx: 0, dy: -1, slideX: 0, slideY: 28 },
    left: { dx: 1, dy: 0, slideX: -28, slideY: 0 },
    right: { dx: -1, dy: 0, slideX: 28, slideY: 0 },
};
const FLOATING_SLIDE = { slideX: 0, slideY: 12 };

const DOCKED_MIN_WIDTH = 360;
const DOCKED_MIN_HEIGHT = 320;
const DOCKED_MAX_SIZE = 1000;

const FLOATING_MARGIN = 8;
const FLOATING_MIN_WIDTH = 360;
const FLOATING_MAX_WIDTH = 1400;
const FLOATING_MIN_HEIGHT = 320;
const FLOATING_MAX_HEIGHT = 1200;
const FLOATING_EDGES = [
    { dx: 0, dy: -1, cursor: Clutter.CursorType.N_RESIZE },
    { dx: 0, dy: 1, cursor: Clutter.CursorType.S_RESIZE },
    { dx: -1, dy: 0, cursor: Clutter.CursorType.W_RESIZE },
    { dx: 1, dy: 0, cursor: Clutter.CursorType.E_RESIZE },
    { dx: -1, dy: -1, cursor: Clutter.CursorType.NW_RESIZE },
    { dx: 1, dy: -1, cursor: Clutter.CursorType.NE_RESIZE },
    { dx: -1, dy: 1, cursor: Clutter.CursorType.SW_RESIZE },
    { dx: 1, dy: 1, cursor: Clutter.CursorType.SE_RESIZE },
];

const DRAWER_PADDING = 24; // both sides
const DRAWER_BORDER = 1;
const CLEAR_CONFIRM_MS = 3500;

function clampFloatingRect({ x, y, width, height }, area) {
    const w = Math.clamp(width, FLOATING_MIN_WIDTH, Math.min(FLOATING_MAX_WIDTH, area.width - 2 * FLOATING_MARGIN));
    const h = Math.clamp(height, FLOATING_MIN_HEIGHT, Math.min(FLOATING_MAX_HEIGHT, area.height - 2 * FLOATING_MARGIN));
    return {
        x: Math.round(Math.clamp(x, area.x + FLOATING_MARGIN, area.x + area.width - w - FLOATING_MARGIN)),
        y: Math.round(Math.clamp(y, area.y + FLOATING_MARGIN, area.y + area.height - h - FLOATING_MARGIN)),
        width: w,
        height: h,
    };
}

// Moves the start (direction -1) or end (1) of a span by delta; returns the new [start, length]
function resizeSpan(direction, delta, start, length, areaStart, areaLength, minLength, maxLength) {
    if (direction === 0)
        return [start, length];
    const end = start + length;
    const available = direction > 0
        ? areaStart + areaLength - FLOATING_MARGIN - start
        : end - areaStart - FLOATING_MARGIN;
    const newLength = Math.round(Math.clamp(length + direction * delta, minLength, Math.min(maxLength, available)));
    return [direction > 0 ? start : end - newLength, newLength];
}

// Position of a resize handle along one axis: over the start (-1) or end (1) of a span, or along it (0)
function getHandleSpan(direction, start, length, { thickness, overhang, inset }) {
    if (direction === 0)
        return [start + inset, length - 2 * inset];
    return [direction < 0 ? start - overhang : start + length + overhang - thickness, thickness];
}

export class BoardDrawer {
    constructor({ settings, storage, clipboard, histories, gettext, onOpenPrefs, onCopyColor }) {
        this._settings = settings;
        this._storage = storage;
        this._clipboard = clipboard;
        this._histories = histories;
        this._ = gettext;
        this._onOpenPrefs = onOpenPrefs;
        this._onCopyColor = onCopyColor;

        this.isOpen = false;
        this._activeTab = 'clipboard';
        this._grab = null;
        this._previousWindow = null;
        this._floatingOrigin = null;
        this._drag = null;
        this._isClearArmed = false;
        this._toastTimerId = 0;

        this._buildActors();
        this._connectSignals();
        this._syncColorScheme();
        this._syncIncognito();
        this._setActiveTab('clipboard');
    }

    get _position() {
        return this._settings.get_string('dock-position');
    }

    get _isFloating() {
        return this._position === 'floating';
    }

    get _activeView() {
        return this._views[this._activeTab];
    }

    _buildActors() {
        const _ = this._;
        const fill = source => new Clutter.BindConstraint({ source, coordinate: Clutter.BindCoordinate.SIZE });

        this._container = new Clutter.Actor({
            visible: false,
            reactive: true,
            constraints: fill(global.stage),
        });

        const backdrop = new St.Widget({
            style_class: 'board-backdrop bms-popup-blur-skip',
            reactive: true,
            constraints: fill(this._container),
        });
        backdrop.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this._container.add_child(backdrop);

        this._drawer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-drawer',
            reactive: true,
            can_focus: true,
        });
        this._blurController = new BlurController(this._settings, this._drawer);
        this._container.add_child(this._blurController.actor);
        this._container.add_child(this._drawer);

        this._buildResizeHandles();

        this._overlayLayer = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            constraints: fill(this._container),
        });
        this._container.add_child(this._overlayLayer);
        this._tooltips = new TooltipManager(this._overlayLayer);
        this._shortcutsDialog = new ShortcutsDialog(this._overlayLayer, this._settings, _);
        this._qrDialog = new QrDialog(this._overlayLayer, _);

        this._buildHeader();
        this._buildViews();

        Main.layoutManager.uiGroup.add_child(this._container);
    }

    _connectDragStart(actor, onPress) {
        actor.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            onPress(event);
            return Clutter.EVENT_STOP;
        });
    }

    _buildResizeHandles() {
        this._resizeGrip = new St.Widget();
        this._dockedHandle = new St.Bin({
            style_class: 'board-resize-handle',
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._resizeGrip,
        });
        this._connectDragStart(this._dockedHandle, event => this._startDockedResize(event));
        this._container.add_child(this._dockedHandle);

        this._floatingHandles = FLOATING_EDGES.map(edge => {
            const actor = new St.Widget({ reactive: true });
            actor.set_cursor_type(edge.cursor);
            this._connectDragStart(actor, event => this._startFloatingResize(edge, event));
            this._container.add_child(actor);
            return { edge, actor };
        });
    }

    _buildHeader() {
        const _ = this._;

        this._tabBar = new St.BoxLayout({ style_class: 'board-tab-bar', y_align: Clutter.ActorAlign.CENTER });
        this._tabDividers = [];
        this._tabLabels = [];
        this._tabButtons = TABS.map(({ id, icon, labelKey }, i) => {
            if (i > 0) {
                const divider = new St.Widget({
                    style_class: 'board-tab-divider',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                this._tabDividers.push(divider);
                this._tabBar.add_child(divider);
            }

            const content = new St.BoxLayout({
                style_class: 'board-mode-tab-content',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            content.add_child(new St.Icon({
                gicon: getIcon(icon),
                icon_size: 14,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const label = new St.Label({ text: _(labelKey), y_align: Clutter.ActorAlign.CENTER });
            this._tabLabels.push(label);
            content.add_child(label);

            const button = new St.Button({
                style_class: 'board-mode-tab',
                can_focus: true,
                accessible_name: label.text,
                child: content,
            });
            this._tooltips.attach(button, () => (label.visible ? null : label.text));
            button.connect('clicked', () => this._switchTab(id));
            this._tabBar.add_child(button);
            return button;
        });

        // The empty space of the header moves the floating drawer, and shows toasts
        this._toastLabel = new St.Label({
            style_class: 'board-toast',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._spacer = new St.Bin({ x_expand: true, reactive: true, child: this._toastLabel });
        this._connectDragStart(this._spacer, event => {
            if (this._isFloating)
                this._startFloatingMove(event);
        });

        const colorButton = this._createHeaderButton('color-select-symbolic', _('Copy Color'), {
            onClicked: () => this._onCopyColor(),
        });
        this._settings.bind('enable-copy-color', colorButton, 'visible', Gio.SettingsBindFlags.GET);

        this._incognitoBtn = this._createHeaderButton('board-incognito-symbolic.svg', _('Toggle Incognito Mode'), {
            styleClass: 'board-circle-btn-incognito',
            getTooltip: () => (this._clipboard.incognito ? _('Disable Incognito Mode') : _('Enable Incognito Mode')),
            onClicked: () => this.showToast(this._clipboard.toggleIncognito() ? _('Incognito On') : _('Incognito Off')),
        });
        this._clearBtn = this._createHeaderButton('user-trash-symbolic', _('Clear Clipboard History'), {
            styleClass: 'board-circle-btn-danger',
            getTooltip: () => (this._isClearArmed ? _('Click again to confirm') : this._clearBtn.accessible_name),
            onClicked: () => this._onClearClicked(),
        });
        const shortcutsButton = this._createHeaderButton('emoji-objects-symbolic', _('Shortcuts'), {
            getTooltip: () => `${_('Shortcuts')} (F1)`,
            onClicked: () => this._toggleShortcutsDialog(),
        });
        const prefsButton = this._createHeaderButton('emblem-system-symbolic', _('Preferences'), {
            onClicked: () => {
                this.close({ immediate: true });
                this._onOpenPrefs();
            },
        });

        this._actionButtons = [colorButton, this._incognitoBtn, this._clearBtn, shortcutsButton, prefsButton];
        this._actionsBox = new St.BoxLayout({ style_class: 'board-header-actions', y_align: Clutter.ActorAlign.CENTER });
        for (const button of this._actionButtons)
            this._actionsBox.add_child(button);

        // _arrangeHeader() adds the tab bar to either the top row or below it
        this._headerTopRow = new St.BoxLayout({ style_class: 'board-header-row', x_expand: true });
        this._headerTopRow.add_child(this._spacer);
        this._headerTopRow.add_child(this._actionsBox);
        this._header = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-header',
            x_expand: true,
        });
        this._header.add_child(this._headerTopRow);
        this._drawer.add_child(this._header);
    }

    _createHeaderButton(icon, name, { styleClass = '', getTooltip = () => name, onClicked }) {
        const button = new St.Button({
            style_class: `board-circle-btn ${styleClass}`,
            can_focus: true,
            accessible_name: name,
            child: new St.Icon({ gicon: getIcon(icon), icon_size: 14 }),
        });
        button.connect('clicked', onClicked);
        this._tooltips.attach(button, getTooltip);
        return button;
    }

    _buildViews() {
        const _ = this._;
        const { path } = Extension.lookupByURL(import.meta.url);
        const dataDir = GLib.build_filenamev([path, 'data']);

        const viewParams = {
            overlayLayer: this._overlayLayer,
            tooltips: this._tooltips,
            gettext: _,
            clipboard: this._clipboard,
            onItemActivated: () => this._onItemActivated(),
        };
        const createPicker = ({ categories, ...params }) => new CatalogPickerView({
            ...viewParams,
            filters: categories.map(({ id, icon, labelKey }) => ({ id, icon, label: _(labelKey) })),
            ...params,
        });

        this._views = {
            clipboard: new ClipboardView({
                ...viewParams,
                settings: this._settings,
                storage: this._storage,
                onUriOpened: () => this.close({ immediate: true }),
                onToast: message => this.showToast(message),
                onShowQr: (text, restoreFocus) => this._qrDialog.open(text, restoreFocus),
            }),
            emoji: createPicker({
                history: this._histories.emoji,
                catalog: new Catalog(
                    `${dataDir}/emoji-keywords`,
                    () => loadJsonFile(`${dataDir}/emoji-catalog.json`)
                ),
                categories: EMOJI_CATEGORIES,
                cellWidth: 46,
                minCols: 5,
                buttonStyleClass: 'board-emoji-btn',
                labelStyleClass: 'board-emoji-char',
                skinToneSettings: this._settings,
                searchHint: _('Search emojis…'),
                filterTooltip: _('Emoji category'),
                strings: {
                    clickHint: _('Click an emoji to paste'),
                    recentHint: _('Right-click an emoji to remove from history'),
                    emptyRecentTitle: _('No recent emojis yet'),
                    emptyRecentSubtitle: _('Emojis you pick will appear here for quick access.'),
                    emptySearchTitle: _('No matching emojis'),
                },
            }),
            emoticon: createPicker({
                history: this._histories.emoticon,
                catalog: new Catalog(`${dataDir}/picker-keywords`, () => EMOTICONS),
                categories: EMOTICON_CATEGORIES,
                cellWidth: 162,
                minCols: 2,
                isWide: true,
                buttonStyleClass: 'board-emoticon-btn',
                labelStyleClass: 'board-emoticon-text',
                searchHint: _('Search emoticons…'),
                filterTooltip: _('Emoticon category'),
                strings: {
                    clickHint: _('Click an emoticon to paste'),
                    recentHint: _('Right-click an emoticon to remove from history'),
                    emptyRecentTitle: _('No recent emoticons yet'),
                    emptyRecentSubtitle: _('Emoticons you pick will appear here for quick access.'),
                    emptySearchTitle: _('No matching emoticons'),
                },
            }),
            symbol: createPicker({
                history: this._histories.symbol,
                catalog: new Catalog(`${dataDir}/picker-keywords`, () => SYMBOLS),
                categories: SYMBOL_CATEGORIES,
                cellWidth: 46,
                minCols: 5,
                buttonStyleClass: 'board-symbol-btn',
                labelStyleClass: 'board-symbol-char',
                searchHint: _('Search symbols…'),
                filterTooltip: _('Symbol category'),
                strings: {
                    clickHint: _('Click a symbol to paste'),
                    recentHint: _('Right-click a symbol to remove from history'),
                    emptyRecentTitle: _('No recent symbols yet'),
                    emptyRecentSubtitle: _('Symbols you pick will appear here for quick access.'),
                    emptySearchTitle: _('No matching symbols'),
                },
            }),
        };

        // Clips the views without clipping the shadow of the drawer
        const viewStack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });
        for (const view of Object.values(this._views))
            viewStack.add_child(view.actor);
        this._drawer.add_child(viewStack);
    }

    _connectSignals() {
        // Shortcuts that work regardless of the focus are handled before the focused actor sees them
        const shortcuts = new Clutter.KeyController();
        shortcuts.connect('key-press', () => {
            const [, symbol] = shortcuts.get_key();
            const [, pressed, latched, locked] = shortcuts.get_state();
            return this._onCapturedKeyPress(symbol, pressed | latched | locked);
        });
        this._container.add_action_full('board-drawer-shortcuts', Clutter.EventPhase.CAPTURE, shortcuts);
        this._container.connect('key-press-event', (_actor, event) => this._onKeyPress(event));

        const relayout = () => {
            if (this.isOpen)
                this._layout();
        };
        this._settings.connectObject(
            'changed::dock-position', () => {
                this._floatingOrigin = null;
                relayout();
            },
            'changed::edge-margin', relayout,
            'changed::drawer-size', relayout,
            'changed::floating-width', relayout,
            'changed::floating-height', relayout,
            'changed::incognito-mode', () => this._syncIncognito(),
            this
        );

        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._interfaceSettings.connectObject('changed::color-scheme', () => this._syncColorScheme(), this);
    }

    _syncColorScheme() {
        const isLight = this._interfaceSettings.get_string('color-scheme') !== 'prefer-dark';
        for (const actor of [this._drawer, this._overlayLayer, this._dockedHandle])
            setStyleClass(actor, 'board-theme-light', isLight);
        this._blurController.setLightTheme(isLight);
        this._views.clipboard.setLightTheme(isLight);
    }

    _syncIncognito() {
        setStyleClass(this._incognitoBtn, 'board-circle-btn-active', this._clipboard.incognito);
    }

    // Clearing requires a second click while the confirmation toast is shown
    _onClearClicked() {
        const _ = this._;
        if (!this._isClearArmed) {
            this.showToast(_('Click again to confirm'), CLEAR_CONFIRM_MS);
            this._setClearArmed(true);
            return;
        }
        if (this._activeTab === 'clipboard')
            this._clipboard.clear();
        else
            this._histories[this._activeTab].clear();
        this.showToast(_(TABS.find(t => t.id === this._activeTab).clearedKey));
    }

    _setClearArmed(armed) {
        this._isClearArmed = armed;
        setStyleClass(this._clearBtn, 'board-circle-btn-danger-armed', armed);
    }

    showToast(message, durationMs = 1800) {
        this._hideToast();
        this._toastLabel.text = message;
        this._toastLabel.visible = true;
        this._toastTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, durationMs, () => {
            this._toastTimerId = 0;
            this._hideToast();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideToast() {
        if (this._toastTimerId)
            GLib.Source.remove(this._toastTimerId);
        this._toastTimerId = 0;
        this._toastLabel.visible = false;
        this._setClearArmed(false);
    }

    _setActiveTab(id) {
        this._tooltips.hide();
        this._hideToast();
        if (id !== this._activeTab)
            this._activeView.onHidden();
        this._activeTab = id;

        const activeIndex = TABS.findIndex(t => t.id === id);
        this._tabButtons.forEach((button, i) => setStyleClass(button, 'board-mode-tab-active', i === activeIndex));
        this._tabDividers.forEach((divider, i) => {
            divider.opacity = i === activeIndex || i + 1 === activeIndex ? 0 : 255;
        });
        for (const [viewId, view] of Object.entries(this._views))
            view.actor.visible = viewId === id;
        this._clearBtn.accessible_name = this._(TABS[activeIndex].clearLabelKey);

        if (this.isOpen)
            this._activeView.onShown();
    }

    _switchTab(id) {
        this._setActiveTab(id);
        this._activeView.focusSearch();
    }

    _getWorkArea() {
        const { layoutManager } = Main;
        let monitor = layoutManager.currentMonitor;
        if (this._isFloating && this._floatingOrigin)
            monitor = layoutManager.findMonitorForPoint(this._floatingOrigin.x, this._floatingOrigin.y) ?? monitor;
        return layoutManager.getWorkAreaForMonitor(monitor.index);
    }

    _computeGeometry(dockedSize = this._settings.get_int('drawer-size')) {
        const area = this._getWorkArea();

        if (this._isFloating) {
            const width = this._settings.get_int('floating-width');
            const height = this._settings.get_int('floating-height');
            const origin = this._floatingOrigin ?? {
                x: area.x + (area.width - width) / 2,
                y: area.y + (area.height - height) / 2,
            };
            return clampFloatingRect({ ...origin, width, height }, area);
        }

        const margin = this._settings.get_int('edge-margin');
        const rect = {
            x: area.x + margin,
            y: area.y + margin,
            width: area.width - 2 * margin,
            height: area.height - 2 * margin,
        };
        const position = this._position;
        if (DOCKS[position].dy !== 0) {
            const maxHeight = Math.min(DOCKED_MAX_SIZE, Math.floor(area.height * 0.65));
            const height = Math.clamp(dockedSize, DOCKED_MIN_HEIGHT, maxHeight);
            return { ...rect, height, y: position === 'top' ? rect.y : rect.y + rect.height - height };
        }
        const maxWidth = Math.min(DOCKED_MAX_SIZE, Math.floor(area.width * 0.60));
        const width = Math.clamp(dockedSize, DOCKED_MIN_WIDTH, maxWidth);
        return { ...rect, width, x: position === 'left' ? rect.x : rect.x + rect.width - width };
    }

    _applyGeometry({ x, y, width, height }) {
        this._drawer.remove_all_transitions();
        this._drawer.set_position(x, y);
        this._drawer.set_size(width, height);
        this._drawer.opacity = 255;
        this._syncTabLabels(width);

        const placeHandle = (actor, { dx, dy }, metrics) => {
            const [handleX, handleWidth] = getHandleSpan(dx, x, width, metrics);
            const [handleY, handleHeight] = getHandleSpan(dy, y, height, metrics);
            actor.set_position(handleX, handleY);
            actor.set_size(handleWidth, handleHeight);
        };
        if (this._isFloating) {
            for (const { edge, actor } of this._floatingHandles) {
                const isCorner = edge.dx !== 0 && edge.dy !== 0;
                placeHandle(actor, edge, { thickness: isCorner ? 12 : 8, overhang: 4, inset: 8 });
            }
        } else {
            placeHandle(this._dockedHandle, DOCKS[this._position], { thickness: 10, overhang: 5, inset: 16 });
        }
    }

    _layout() {
        const position = this._position;
        const isFloating = this._isFloating;
        const isHorizontal = !isFloating && DOCKS[position].dy !== 0;
        const geometry = this._computeGeometry();

        const isFlush = !isFloating && this._settings.get_int('edge-margin') === 0;
        setStyleClass(this._drawer, 'board-drawer-flush', isFlush);
        for (const dock of Object.keys(DOCKS))
            setStyleClass(this._drawer, `board-drawer-flush-${dock}`, isFlush && dock === position);

        this._dockedHandle.visible = !isFloating;
        this._resizeGrip.style_class = isHorizontal ? 'board-resize-grip-h' : 'board-resize-grip-v';
        this._dockedHandle.set_cursor_type(isHorizontal ? Clutter.CursorType.NS_RESIZE : Clutter.CursorType.EW_RESIZE);
        for (const { actor } of this._floatingHandles)
            actor.visible = isFloating;
        this._spacer.set_cursor_type(isFloating ? Clutter.CursorType.GRAB : Clutter.CursorType.DEFAULT);

        // A floating drawer has a single header row if everything fits into it
        this._arrangeHeader(isHorizontal || isFloating);
        if (isFloating && !this._syncTabLabels(geometry.width))
            this._arrangeHeader(false);
        for (const view of Object.values(this._views))
            view.setLayout(isHorizontal, geometry.width - DRAWER_PADDING, geometry.height - DRAWER_PADDING);
        this._applyGeometry(geometry);
    }

    _arrangeHeader(isSingleRow) {
        const parent = isSingleRow ? this._headerTopRow : this._header;
        if (this._tabBar.get_parent() === parent)
            return;

        this._tabBar.get_parent()?.remove_child(this._tabBar);
        parent.insert_child_at_index(this._tabBar, isSingleRow ? 0 : 1);
        setStyleClass(this._tabBar, 'board-tab-bar-compact', !isSingleRow);
        for (const actor of [this._tabBar, ...this._tabButtons])
            actor.x_expand = !isSingleRow;
    }

    // Shows only the icons of the tabs if their titles don't fit; returns whether they do
    _syncTabLabels(drawerWidth) {
        for (const label of this._tabLabels)
            label.visible = true;

        let [, requiredWidth] = this._tabBar.get_preferred_width(-1);
        if (this._tabBar.get_parent() === this._headerTopRow) {
            const [, actionsWidth] = this._actionsBox.get_preferred_width(-1);
            // On both sides of the spacer
            const spacing = 2 * this._headerTopRow.get_theme_node().get_length('spacing');
            requiredWidth += actionsWidth + spacing;
        }

        const fits = requiredWidth <= drawerWidth - DRAWER_PADDING - 2 * DRAWER_BORDER;
        for (const label of this._tabLabels)
            label.visible = fits;
        return fits;
    }

    // onMotion receives the distance from the start and the pointer position
    _startDrag(event, onMotion, onEnd) {
        this._tooltips.hide();
        this._activeView.closePopups();

        const [startX, startY] = event.get_coords();
        this._drag = { onEnd };
        this._container.connectObject(
            'motion-event', (_actor, motionEvent) => {
                const [x, y] = motionEvent.get_coords();
                onMotion(x - startX, y - startY, x, y);
                return Clutter.EVENT_STOP;
            },
            'button-release-event', () => {
                this._endDrag();
                return Clutter.EVENT_STOP;
            },
            this._drag
        );
    }

    _endDrag() {
        if (!this._drag)
            return;
        const { onEnd } = this._drag;
        this._container.disconnectObject(this._drag);
        this._drag = null;
        onEnd();
    }

    _startDockedResize(event) {
        const { dx, dy } = DOCKS[this._position];
        const getSize = ({ width, height }) => (dy !== 0 ? height : width);
        const startSize = getSize(this._computeGeometry());
        let size = startSize;

        setStyleClass(this._dockedHandle, 'board-resize-handle-active', true);
        this._startDrag(event, (deltaX, deltaY) => {
            const geometry = this._computeGeometry(Math.round(startSize + dx * deltaX + dy * deltaY));
            size = getSize(geometry);
            this._applyGeometry(geometry);
        }, () => {
            setStyleClass(this._dockedHandle, 'board-resize-handle-active', false);
            this._settings.set_int('drawer-size', size);
        });
    }

    _startFloatingResize({ dx, dy }, event) {
        const area = this._getWorkArea();
        const start = this._computeGeometry();
        let { width, height } = start;

        this._startDrag(event, (deltaX, deltaY) => {
            let x, y;
            [x, width] = resizeSpan(
                dx, deltaX, start.x, start.width, area.x, area.width, FLOATING_MIN_WIDTH, FLOATING_MAX_WIDTH);
            [y, height] = resizeSpan(
                dy, deltaY, start.y, start.height, area.y, area.height, FLOATING_MIN_HEIGHT, FLOATING_MAX_HEIGHT);
            this._floatingOrigin = { x, y };
            this._applyGeometry({ x, y, width, height });
        }, () => {
            this._settings.set_int('floating-width', width);
            this._settings.set_int('floating-height', height);
        });
    }

    _startFloatingMove(event) {
        const start = this._computeGeometry();
        this._spacer.set_cursor_type(Clutter.CursorType.GRABBING);

        this._startDrag(event, (deltaX, deltaY, pointerX, pointerY) => {
            const monitor = Main.layoutManager.findMonitorForPoint(pointerX, pointerY);
            const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            const geometry = clampFloatingRect({ ...start, x: start.x + deltaX, y: start.y + deltaY }, area);
            this._floatingOrigin = { x: geometry.x, y: geometry.y };
            this._applyGeometry(geometry);
        }, () => this._spacer.set_cursor_type(Clutter.CursorType.GRAB));
    }

    open(tabId) {
        this._setActiveTab(tabId);
        if (this.isOpen) {
            this._activeView.focusSearch();
            return;
        }

        this._previousWindow = global.display.focus_window;
        // popModal() restores the current key focus, which must not be an actor of the
        // Shell for the keyboard focus to return to the window
        global.stage.set_key_focus(null);

        if (this._isFloating) {
            const [x, y] = global.get_pointer();
            this._floatingOrigin = { x, y };
            const area = this._getWorkArea();
            this._floatingOrigin = clampFloatingRect({
                x: x - 24,
                y: y + 12,
                width: this._settings.get_int('floating-width'),
                height: this._settings.get_int('floating-height'),
            }, area);
        }

        this.isOpen = true;
        // Shown first, as the size of the tabs can't be measured while they are hidden
        this._container.visible = true;
        this._layout();
        this._grab = Main.pushModal(this._container, { actionMode: Shell.ActionMode.POPUP });
        this._activeView.onShown();
        this._activeView.focusSearch();

        if (!isReducedMotionEnabled()) {
            const { x, y } = this._drawer;
            const { slideX, slideY } = DOCKS[this._position] ?? FLOATING_SLIDE;
            this._drawer.set_position(x + slideX, y + slideY);
            this._drawer.opacity = 0;
            this._drawer.ease({
                x,
                y,
                opacity: 255,
                duration: 170,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    close({ immediate = false } = {}) {
        if (!this.isOpen)
            return;

        this._endDrag();
        this.isOpen = false;
        this._hideToast();
        this._tooltips.hide();
        this._qrDialog.close();
        this._shortcutsDialog.close();
        this._drawer.remove_all_transitions();

        if (immediate || isReducedMotionEnabled()) {
            this._container.visible = false;
        } else {
            const { x, y } = this._computeGeometry();
            const { slideX, slideY } = DOCKS[this._position] ?? FLOATING_SLIDE;
            this._drawer.ease({
                x: x + slideX / 2,
                y: y + slideY / 2,
                opacity: 0,
                duration: 130,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => (this._container.visible = false),
            });
        }

        Main.popModal(this._grab);
        this._grab = null;
        this._activeView.onHidden();

        if (!this._settings.get_boolean('remember-state')) {
            for (const view of Object.values(this._views))
                view.resetState();
            this._setActiveTab('clipboard');
        }
    }

    toggle(tabId = this._activeTab) {
        if (this.isOpen && tabId === this._activeTab)
            this.close();
        else
            this.open(tabId);
    }

    _onItemActivated() {
        // The drawer may have been closed while an image was still loading
        if (!this.isOpen)
            return;
        this.close({ immediate: true });

        // The window has no compositor actor anymore if it was closed in the meantime
        const window = this._previousWindow;
        if (window?.get_compositor_private() && !window.has_focus())
            window.activate(global.display.get_current_time_roundtrip());
        this._clipboard.triggerAutoPaste();
    }

    _cycleFocus(direction) {
        const zones = [
            {
                contains: actor => this._tabButtons.includes(actor),
                focus: () => this._tabButtons[TABS.findIndex(t => t.id === this._activeTab)].grab_key_focus(),
            },
            ...this._activeView.focusZones.filter(z => !z.isEmpty?.()),
            {
                contains: actor => this._actionButtons.includes(actor),
                focus: () => this._actionButtons.find(b => b.visible).grab_key_focus(),
            },
        ];
        const focused = global.stage.get_key_focus();
        const index = zones.findIndex(z => z.contains(focused));
        const nextIndex = index === -1 ? 0 : (index + direction + zones.length) % zones.length;
        zones[nextIndex].focus();
    }

    _handleHeaderKeyPress(symbol) {
        const focused = global.stage.get_key_focus();
        const buttons = [this._tabButtons, this._actionButtons.filter(b => b.visible)]
            .find(group => group.includes(focused));
        if (!buttons)
            return false;

        if (symbol === Clutter.KEY_Down) {
            this._activeView.focusSearch();
            return true;
        }
        if (symbol !== Clutter.KEY_Left && symbol !== Clutter.KEY_Right)
            return false;

        const direction = symbol === Clutter.KEY_Right ? 1 : -1;
        const index = (buttons.indexOf(focused) + direction + buttons.length) % buttons.length;
        buttons[index].grab_key_focus();
        if (buttons === this._tabButtons)
            this._setActiveTab(TABS[index].id);
        return true;
    }

    _toggleShortcutsDialog() {
        this._tooltips.hide();
        this._qrDialog.close();
        this._activeView.closePopups();
        const previousFocus = global.stage.get_key_focus();
        this._shortcutsDialog.toggle(() => {
            if (previousFocus?.mapped)
                previousFocus.grab_key_focus();
            else
                this._activeView.focusSearch();
        });
    }

    _onCapturedKeyPress(symbol, state) {
        const altHeld = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const ctrlHeld = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const shiftHeld = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

        if (symbol === Clutter.KEY_F1 ||
            (ctrlHeld && (symbol === Clutter.KEY_question || (shiftHeld && symbol === Clutter.KEY_slash)))) {
            this._toggleShortcutsDialog();
            return Clutter.EVENT_STOP;
        }

        if (this._shortcutsDialog.isOpen || this._qrDialog.isOpen)
            return Clutter.EVENT_PROPAGATE;

        const tab = TABS[getDigit(symbol) - 1];
        if (altHeld && !ctrlHeld && tab) {
            this._switchTab(tab.id);
            return Clutter.EVENT_STOP;
        }

        if (ctrlHeld && (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab)) {
            const direction = shiftHeld ? -1 : 1;
            const index = TABS.findIndex(t => t.id === this._activeTab);
            this._switchTab(TABS[(index + direction + TABS.length) % TABS.length].id);
            return Clutter.EVENT_STOP;
        }

        if (ctrlHeld && !altHeld && (symbol === Clutter.KEY_f || symbol === Clutter.KEY_F)) {
            this._tooltips.hide();
            this._activeView.closePopups();
            this._activeView.focusSearch();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onKeyPress(event) {
        const symbol = event.get_key_symbol();
        const state = event.get_state();
        this._tooltips.hide();

        const popup = [this._qrDialog, this._shortcutsDialog, ...this._activeView.popups].find(p => p.isOpen);
        if (popup) {
            popup.handleKeyPress(symbol);
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Escape) {
            if (!this._activeView.clearFocusedSearch())
                this.close();
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            this._cycleFocus(state & Clutter.ModifierType.SHIFT_MASK ? -1 : 1);
            return Clutter.EVENT_STOP;
        }

        return this._handleHeaderKeyPress(symbol) || this._activeView.handleKeyPress(symbol, state);
    }

    destroy() {
        this.close({ immediate: true });
        this._hideToast();
        this._tooltips.hide();
        this._settings.disconnectObject(this);
        this._interfaceSettings.disconnectObject(this);
        for (const view of Object.values(this._views))
            view.destroy();
        this._blurController.destroy();
        this._container.destroy();
    }
}
