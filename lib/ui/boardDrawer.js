import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    applySkinTone,
    clearEmojiData,
    EMOJI_CATEGORIES,
    EMOJI_SKIN_TONES,
    getAllEmojis,
    getCategoryEmojis,
    isEmojiDataLoaded,
    loadEmojiData,
    searchEmojis,
} from '../emojiData.js';
import {
    clearEmoticonData,
    EMOTICON_CATEGORIES,
    getAllEmoticons,
    getCategoryEmoticons,
    isEmoticonDataLoaded,
    loadEmoticonData,
    searchEmoticons,
} from '../emoticonData.js';
import {
    clearSymbolData,
    getAllSymbols,
    getCategorySymbols,
    isSymbolDataLoaded,
    loadSymbolData,
    searchSymbols,
    SYMBOL_CATEGORIES,
} from '../symbolData.js';
import { BlurController } from './blurSupport.js';
import { CatalogPickerView } from './catalogPickerView.js';
import { ClipboardView } from './clipboardView.js';
import { QrOverlay } from './qrOverlay.js';
import { ShortcutsOverlay } from './shortcutsOverlay.js';
import { TooltipManager } from './tooltip.js';
import { getMonitorForPoint, isReducedMotionEnabled, loadExtensionIcon } from './viewUtils.js';

const N_ = s => s;
const TAB_ORDER = ['clipboard', 'emoji', 'emoticon', 'symbol'];
const ALT_TAB_KEYS = [Clutter.KEY_1, Clutter.KEY_2, Clutter.KEY_3, Clutter.KEY_4];
const ALT_KP_TAB_KEYS = [Clutter.KEY_KP_1, Clutter.KEY_KP_2, Clutter.KEY_KP_3, Clutter.KEY_KP_4];
const FLUSH_CLASSES = [
    'board-drawer-flush',
    'board-drawer-flush-bottom',
    'board-drawer-flush-top',
    'board-drawer-flush-left',
    'board-drawer-flush-right',
];
const FLOATING_PAD = 8;
const FLOATING_MIN_W = 360;
const FLOATING_MAX_W = 1400;
const FLOATING_MIN_H = 320;
const FLOATING_MAX_H = 1200;
const FLOATING_EDGES = [
    { id: 'n', dx: 0, dy: -1, cursor: Clutter.CursorType.N_RESIZE },
    { id: 's', dx: 0, dy: 1, cursor: Clutter.CursorType.S_RESIZE },
    { id: 'w', dx: -1, dy: 0, cursor: Clutter.CursorType.W_RESIZE },
    { id: 'e', dx: 1, dy: 0, cursor: Clutter.CursorType.E_RESIZE },
    { id: 'nw', dx: -1, dy: -1, cursor: Clutter.CursorType.NW_RESIZE },
    { id: 'ne', dx: 1, dy: -1, cursor: Clutter.CursorType.NE_RESIZE },
    { id: 'sw', dx: -1, dy: 1, cursor: Clutter.CursorType.SW_RESIZE },
    { id: 'se', dx: 1, dy: 1, cursor: Clutter.CursorType.SE_RESIZE },
];

export class BoardDrawer {
    constructor({
        extensionPath,
        settings,
        storage,
        clipboardManager,
        emojiHistory,
        emoticonHistory,
        symbolHistory,
        gettext,
        onOpenPrefs,
        onCopyColor,
    }) {
        this._extensionPath = extensionPath;
        this._settings = settings;
        this._storage = storage;
        this._clipboard = clipboardManager;
        this._emojiHistory = emojiHistory;
        this._emoticonHistory = emoticonHistory;
        this._symbolHistory = symbolHistory;
        this._ = gettext;
        this._onOpenPrefs = onOpenPrefs;
        this._onCopyColor = onCopyColor;

        this._isOpen = false;
        this._isHorizontal = true;
        this._appliedPosition = null;
        this._headerSingleRow = null;
        this._appliedContentWidth = 0;
        this._appliedContentHeight = 0;
        this._activeTab = 'clipboard';
        this._grab = null;
        this._previousWindow = null;
        this._toastTimeoutId = 0;
        this._clearArmed = false;
        this._clearArmTimeoutId = 0;

        this._floatingAnchor = null;
        this._floatingHandles = [];
        this._headerDragPressId = 0;
        this._pointerOp = null;
        this._pointerMotionId = 0;
        this._pointerReleaseId = 0;

        this._clipboardGicon = loadExtensionIcon(extensionPath, 'board-symbolic.svg');
        this._incognitoGicon = loadExtensionIcon(extensionPath, 'board-incognito-symbolic.svg');
        this._emoticonGicon = loadExtensionIcon(extensionPath, 'board-emoticons-symbolic.svg');
        this._symbolGicon = loadExtensionIcon(extensionPath, 'board-symbols-symbolic.svg');
        this._qrGicon = loadExtensionIcon(extensionPath, 'board-qr-symbolic.svg');

        this._buildActors();
        this._connectSignals();
        this._syncColorScheme();
        this._applyPositionLayout();
        this._updateIncognitoUi(this._clipboard.incognito);
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildActors() {
        const _ = this._;

        this._container = new Clutter.Actor({
            visible: false,
            reactive: true,
        });

        // Transparent click-outside catcher (no screen shadow; explicitly skipped by Blur my Shell)
        this._backdrop = new St.Widget({
            style_class: 'board-backdrop bms-popup-blur-skip',
            reactive: true,
        });
        this._backdrop.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this._container.add_child(this._backdrop);

        // Dedicated non-reactive rounded frosted-glass blur layer behind the drawer
        this._blurBg = new Clutter.Actor({
            reactive: false,
            visible: false,
            clip_to_allocation: true,
        });
        this._container.add_child(this._blurBg);

        const initialBlurClass = this._settings.get_string('background-blur') === 'off'
            ? 'bms-popup-blur-skip'
            : 'bms-popup-blur-target';

        this._drawer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: `board-drawer ${initialBlurClass}`,
            reactive: true,
            can_focus: true,
        });
        this._container.add_child(this._drawer);

        // Interactive inner-edge resize handle
        this._resizeGrip = new St.Widget({
            style_class: 'board-resize-grip-h',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._resizeHandle = new St.Bin({
            style_class: 'board-resize-handle',
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._resizeGrip,
        });
        this._resizeHandlePressId = this._resizeHandle.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            this._beginDockedResize(event);
            return Clutter.EVENT_STOP;
        });
        this._container.add_child(this._resizeHandle);

        // Invisible 8-way edge & corner resize handles for floating mode
        for (const edge of FLOATING_EDGES) {
            const handle = new St.Widget({
                reactive: true,
                visible: false,
            });
            handle.set_cursor_type(edge.cursor);
            const pressId = handle.connect('button-press-event', (_actor, event) => {
                if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                    return Clutter.EVENT_PROPAGATE;
                this._beginFloatingResize(edge, event);
                return Clutter.EVENT_STOP;
            });
            this._container.add_child(handle);
            this._floatingHandles.push({ edge, actor: handle, pressId });
        }

        // Overlay layer above the drawer for native dropdown popovers and tooltips
        this._overlayLayer = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
        });
        this._container.add_child(this._overlayLayer);

        this._tooltips = new TooltipManager(this._overlayLayer);
        this._shortcutsOverlay = new ShortcutsOverlay({
            settings: this._settings,
            overlayLayer: this._overlayLayer,
            gettext: _,
        });
        this._qrOverlay = new QrOverlay({
            qrGicon: this._qrGicon,
            overlayLayer: this._overlayLayer,
            gettext: _,
        });

        this._buildHeader();

        // Views stack (clips child views without clipping the drawer's rounded box-shadow)
        this._viewsStack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });

        // Global Paste-on-Selection handler applied uniformly across Clipboard, Emoji, Emoticons, and Symbols
        const onActivated = () => {
            const targetWin = this._previousWindow;
            this.close({ immediate: true, restoreFocus: true });
            this._clipboard.triggerAutoPaste(targetWin);
        };

        const onToast = msg => this.showToast(msg);

        this._clipboardView = new ClipboardView({
            settings: this._settings,
            clipboardManager: this._clipboard,
            storage: this._storage,
            overlayLayer: this._overlayLayer,
            tooltipManager: this._tooltips,
            qrGicon: this._qrGicon,
            gettext: _,
            onItemActivated: onActivated,
            onCloseDrawer: () => this.close({ immediate: true }),
            onStatusToast: onToast,
            onShowQr: (text, onCloseFocus) => {
                this._tooltips.hide();
                this._shortcutsOverlay.close(false);
                this._qrOverlay.open(text, onCloseFocus);
            },
        });

        this._emojiView = new CatalogPickerView({
            clipboardManager: this._clipboard,
            history: this._emojiHistory,
            overlayLayer: this._overlayLayer,
            tooltipManager: this._tooltips,
            gettext: _,
            onItemActivated: onActivated,
            categories: EMOJI_CATEGORIES,
            getAll: getAllEmojis,
            getByCategory: getCategoryEmojis,
            search: searchEmojis,
            valueKey: 'char',
            cellWidth: 46,
            minCols: 5,
            btnStyleClass: 'board-emoji-btn',
            labelStyleClass: 'board-emoji-char',
            skinToneSettings: this._settings,
            skinTones: EMOJI_SKIN_TONES,
            applySkinTone,
            ensureLoaded: () => loadEmojiData(this._extensionPath),
            isLoaded: isEmojiDataLoaded,
            onDestroy: clearEmojiData,
            strings: {
                searchHint: N_('Search emojis…'),
                categoryTooltip: N_('Emoji category'),
                clickHint: N_('Click an emoji to paste'),
                recentHint: N_('Right-click an emoji to remove from history'),
                emptyRecentTitle: N_('No recent emojis yet'),
                emptyRecentSubtitle: N_('Emojis you pick will appear here for quick access.'),
                emptySearchTitle: N_('No matching emojis'),
            },
        });

        this._emoticonView = new CatalogPickerView({
            clipboardManager: this._clipboard,
            history: this._emoticonHistory,
            overlayLayer: this._overlayLayer,
            tooltipManager: this._tooltips,
            gettext: _,
            onItemActivated: onActivated,
            categories: EMOTICON_CATEGORIES,
            getAll: getAllEmoticons,
            getByCategory: getCategoryEmoticons,
            search: searchEmoticons,
            valueKey: 'text',
            cellWidth: 162,
            minCols: 2,
            homogeneousRows: true,
            ellipsizeLabel: true,
            btnStyleClass: 'board-emoticon-btn',
            labelStyleClass: 'board-emoticon-text',
            ensureLoaded: () => loadEmoticonData(this._extensionPath),
            isLoaded: isEmoticonDataLoaded,
            onDestroy: clearEmoticonData,
            strings: {
                searchHint: N_('Search emoticons…'),
                categoryTooltip: N_('Emoticon category'),
                clickHint: N_('Click an emoticon to paste'),
                recentHint: N_('Right-click an emoticon to remove from history'),
                emptyRecentTitle: N_('No recent emoticons yet'),
                emptyRecentSubtitle: N_('Emoticons you pick will appear here for quick access.'),
                emptySearchTitle: N_('No matching emoticons'),
            },
        });

        this._symbolView = new CatalogPickerView({
            clipboardManager: this._clipboard,
            history: this._symbolHistory,
            overlayLayer: this._overlayLayer,
            tooltipManager: this._tooltips,
            gettext: _,
            onItemActivated: onActivated,
            categories: SYMBOL_CATEGORIES.map(c => (
                c.customIcon
                    ? { ...c, gicon: loadExtensionIcon(this._extensionPath, c.customIcon) }
                    : c
            )),
            getAll: getAllSymbols,
            getByCategory: getCategorySymbols,
            search: searchSymbols,
            valueKey: 'char',
            cellWidth: 46,
            minCols: 5,
            btnStyleClass: 'board-symbol-btn',
            labelStyleClass: 'board-symbol-char',
            ensureLoaded: () => loadSymbolData(this._extensionPath),
            isLoaded: isSymbolDataLoaded,
            onDestroy: clearSymbolData,
            strings: {
                searchHint: N_('Search symbols…'),
                categoryTooltip: N_('Symbol category'),
                clickHint: N_('Click a symbol to paste'),
                recentHint: N_('Right-click a symbol to remove from history'),
                emptyRecentTitle: N_('No recent symbols yet'),
                emptyRecentSubtitle: N_('Symbols you pick will appear here for quick access.'),
                emptySearchTitle: N_('No matching symbols'),
            },
        });

        this._views = {
            clipboard: this._clipboardView,
            emoji: this._emojiView,
            emoticon: this._emoticonView,
            symbol: this._symbolView,
        };

        for (const view of Object.values(this._views))
            this._viewsStack.add_child(view.actor);
        this._drawer.add_child(this._viewsStack);

        Main.layoutManager.uiGroup.add_child(this._container);
        this._blurController = new BlurController(this._settings, this._blurBg, this._drawer);
        this._setActiveTab('clipboard', false);
    }

    _buildHeader() {
        const _ = this._;

        this._header = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-header',
            x_expand: true,
        });

        this._headerTopRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-header-row',
            x_expand: true,
        });

        this._viewSwitcher = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-tab-bar',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._tabButtons = new Map();
        this._tabButtonList = [];
        this._tabDividers = [];
        const tabs = [
            { id: 'clipboard', gicon: this._clipboardGicon, label: _('Clipboard') },
            { id: 'emoji', icon: 'face-smile-symbolic', label: _('Emoji') },
            { id: 'emoticon', gicon: this._emoticonGicon, label: _('Emoticons') },
            { id: 'symbol', gicon: this._symbolGicon, label: _('Symbols') },
        ];

        tabs.forEach((tab, idx) => {
            if (idx > 0) {
                const divider = new St.Widget({
                    style_class: 'board-tab-divider',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                this._tabDividers.push(divider);
                this._viewSwitcher.add_child(divider);
            }

            const content = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-mode-tab-content',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const iconProps = {
                icon_size: 14,
                y_align: Clutter.ActorAlign.CENTER,
            };
            if (tab.gicon)
                iconProps.gicon = tab.gicon;
            else
                iconProps.icon_name = tab.icon;
            content.add_child(new St.Icon(iconProps));
            content.add_child(new St.Label({
                text: tab.label,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            const btn = new St.Button({
                style_class: 'board-mode-tab',
                can_focus: true,
                child: content,
            });
            btn.connect('clicked', () => this._setActiveTab(tab.id, true));
            this._tabButtons.set(tab.id, btn);
            this._tabButtonList.push(btn);
            this._viewSwitcher.add_child(btn);
        });

        this._spacerBin = new St.Bin({
            x_expand: true,
            reactive: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });
        this._headerDragPressId = this._spacerBin.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY ||
                this._settings.get_string('dock-position') !== 'floating')
                return Clutter.EVENT_PROPAGATE;
            this._beginFloatingMove(event);
            return Clutter.EVENT_STOP;
        });
        this._toastLabel = new St.Label({
            style_class: 'board-toast',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._spacerBin.set_child(this._toastLabel);

        this._actionsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-header-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._colorBtn = this._createCircleButton({
            iconName: 'color-select-symbolic',
            accessibleName: _('Copy Color'),
            tooltip: _('Copy Color'),
            onClick: () => {
                if (this._onCopyColor)
                    this._onCopyColor();
            },
        });
        this._colorBtn.visible = this._settings.get_boolean('enable-copy-color');

        this._incognitoBtn = this._createCircleButton({
            gicon: this._incognitoGicon,
            extraClass: 'board-circle-btn-incognito',
            accessibleName: _('Toggle Incognito Mode'),
            tooltip: () => (
                this._clipboard.incognito ? _('Disable Incognito Mode') : _('Enable Incognito Mode')
            ),
            onClick: () => {
                const active = this._clipboard.toggleIncognito();
                this.showToast(active ? _('Incognito On') : _('Incognito Off'));
            },
        });

        this._clearBtn = this._createCircleButton({
            iconName: 'user-trash-symbolic',
            extraClass: 'board-circle-btn-danger',
            accessibleName: _('Clear Clipboard History'),
            tooltip: () => (this._clearArmed ? _('Click again to confirm') : this._getClearMeta().label),
            onClick: () => {
                if (this._clearArmed) {
                    this._disarmClear();
                    const meta = this._getClearMeta();
                    meta.clear();
                    this.showToast(meta.toast);
                } else {
                    this._armClear();
                }
            },
        });

        this._shortcutsBtn = this._createCircleButton({
            iconName: 'emoji-objects-symbolic',
            accessibleName: _('Shortcuts'),
            tooltip: `${_('Shortcuts')} (F1)`,
            onClick: () => this._toggleShortcutsOverlay(),
        });

        this._prefsBtn = this._createCircleButton({
            iconName: 'emblem-system-symbolic',
            accessibleName: _('Preferences'),
            tooltip: _('Preferences'),
            onClick: () => {
                this.close({ immediate: true });
                if (this._onOpenPrefs)
                    this._onOpenPrefs();
            },
        });

        this._actionButtonList = [
            this._colorBtn,
            this._incognitoBtn,
            this._clearBtn,
            this._shortcutsBtn,
            this._prefsBtn,
        ];
        for (const btn of this._actionButtonList)
            this._actionsBox.add_child(btn);

        this._header.add_child(this._headerTopRow);
        this._drawer.add_child(this._header);
    }

    _createCircleButton({ iconName = null, gicon = null, extraClass = '', accessibleName, tooltip, onClick }) {
        const iconProps = {
            icon_size: 14,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        };
        if (gicon)
            iconProps.gicon = gicon;
        else
            iconProps.icon_name = iconName;

        const btn = new St.Button({
            style_class: extraClass ? `board-circle-btn ${extraClass}` : 'board-circle-btn',
            can_focus: true,
            accessible_name: accessibleName,
            child: new St.Icon(iconProps),
        });
        btn.connect('clicked', onClick);
        this._tooltips.attach(btn, tooltip);
        return btn;
    }

    _getClearMeta() {
        const _ = this._;
        const map = {
            emoji: {
                label: _('Clear Emoji History'),
                toast: _('Cleared emoji history'),
                clear: () => this._emojiHistory.clear(),
            },
            emoticon: {
                label: _('Clear Emoticon History'),
                toast: _('Cleared emoticon history'),
                clear: () => this._emoticonHistory.clear(),
            },
            symbol: {
                label: _('Clear Symbol History'),
                toast: _('Cleared symbol history'),
                clear: () => this._symbolHistory.clear(),
            },
        };
        return map[this._activeTab] || {
            label: _('Clear Clipboard History'),
            toast: _('Cleared unpinned items'),
            clear: () => this._clipboard.clearUnpinned(),
        };
    }

    _armClear() {
        this._clearArmed = true;
        this._clearBtn.add_style_class_name('board-circle-btn-danger-armed');
        this.showToast(this._('Click again to confirm'), 3500);

        if (this._clearArmTimeoutId) {
            GLib.Source.remove(this._clearArmTimeoutId);
            this._clearArmTimeoutId = 0;
        }
        this._clearArmTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3500, () => {
            this._clearArmTimeoutId = 0;
            this._disarmClear();
            return GLib.SOURCE_REMOVE;
        });
    }

    _disarmClear() {
        if (this._clearArmTimeoutId) {
            GLib.Source.remove(this._clearArmTimeoutId);
            this._clearArmTimeoutId = 0;
        }
        if (!this._clearArmed)
            return;
        this._clearArmed = false;
        this._clearBtn.remove_style_class_name('board-circle-btn-danger-armed');
        if (this._toastLabel.get_text() === this._('Click again to confirm')) {
            this._toastLabel.visible = false;
            if (this._toastTimeoutId) {
                GLib.Source.remove(this._toastTimeoutId);
                this._toastTimeoutId = 0;
            }
        }
    }

    _connectSignals() {
        this._shortcutController = new Clutter.KeyController();
        this._shortcutPressId = this._shortcutController.connect('key-press', () => {
            const [, symbol] = this._shortcutController.get_key();
            const [, pressed, latched, locked] = this._shortcutController.get_state();
            return this._onCapturedKeyPress(symbol, pressed | latched | locked);
        });
        this._container.add_action_full(
            'board-drawer-shortcuts',
            Clutter.EventPhase.CAPTURE,
            this._shortcutController
        );

        this._keyPressId = this._container.connect('key-press-event', (_actor, event) => {
            return this._onKeyPress(event);
        });

        const relayout = () => {
            this._applyPositionLayout();
            if (this._isOpen)
                this._positionDrawer(false);
        };
        const repositionIfOpen = () => {
            if (this._isOpen && !this._pointerOp) {
                this._applyPositionLayout();
                this._positionDrawer(false);
            }
        };
        this._settingsSignalIds = [
            this._settings.connect('changed::dock-position', () => {
                this._floatingAnchor = null;
                relayout();
            }),
            this._settings.connect('changed::edge-margin', relayout),
            this._settings.connect('changed::drawer-size', repositionIfOpen),
            this._settings.connect('changed::floating-width', repositionIfOpen),
            this._settings.connect('changed::floating-height', repositionIfOpen),
            this._settings.connect('changed::enable-copy-color', () => {
                this._colorBtn.visible = this._settings.get_boolean('enable-copy-color');
            }),
        ];

        this._unsubIncognito = this._clipboard.onIncognitoChanged(active => {
            this._updateIncognitoUi(active);
        });

        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._colorSchemeSignalId = this._interfaceSettings.connect(
            'changed::color-scheme',
            () => this._syncColorScheme()
        );
    }

    _syncColorScheme() {
        const scheme = this._interfaceSettings.get_string('color-scheme') || 'prefer-dark';
        const isLight = scheme !== 'prefer-dark';
        for (const widget of [this._drawer, this._overlayLayer, this._resizeHandle]) {
            if (isLight)
                widget.add_style_class_name('board-theme-light');
            else
                widget.remove_style_class_name('board-theme-light');
        }
        this._blurController.setLightTheme(isLight);
        this._clipboardView.setLightTheme(isLight);
    }

    _updateIncognitoUi(active) {
        if (active)
            this._incognitoBtn.add_style_class_name('board-circle-btn-active');
        else
            this._incognitoBtn.remove_style_class_name('board-circle-btn-active');
    }

    _syncViewsLayout(contentWidth, contentHeight, force = false) {
        const sizeChanged =
            Math.abs(this._appliedContentWidth - contentWidth) > 8 ||
            Math.abs(this._appliedContentHeight - contentHeight) > 8;
        if (!force && !sizeChanged)
            return;

        this._appliedContentWidth = contentWidth;
        this._appliedContentHeight = contentHeight;
        for (const view of Object.values(this._views))
            view.setLayout(this._isHorizontal, contentWidth, contentHeight);
    }

    _applyPositionLayout(force = false) {
        const pos = this._settings.get_string('dock-position');
        const isHorizontal = pos === 'bottom' || pos === 'top';
        const isFloating = pos === 'floating';
        const { width, height } = this._computeDrawerGeometry();
        const contentWidth = Math.max(260, width - 24);
        const contentHeight = Math.max(200, height - 24);
        const posChanged = force || this._appliedPosition !== pos;
        const singleRowHeader = isHorizontal || (isFloating && width >= 580);
        const headerChanged = force || this._headerSingleRow !== singleRowHeader;

        this._isHorizontal = isHorizontal;
        this._syncFlushStyle(pos);

        if (posChanged) {
            this._appliedPosition = pos;
            if (!isFloating) {
                this._resizeGrip.style_class = isHorizontal ? 'board-resize-grip-h' : 'board-resize-grip-v';
                this._resizeHandle.set_cursor_type(
                    isHorizontal ? Clutter.CursorType.NS_RESIZE : Clutter.CursorType.EW_RESIZE
                );
            }
            this._spacerBin.set_cursor_type(
                isFloating ? Clutter.CursorType.GRAB : Clutter.CursorType.DEFAULT
            );
        }

        if (headerChanged) {
            this._headerSingleRow = singleRowHeader;
            for (const child of [this._viewSwitcher, this._spacerBin, this._actionsBox]) {
                const parent = child.get_parent();
                if (parent)
                    parent.remove_child(child);
            }

            if (singleRowHeader) {
                this._viewSwitcher.remove_style_class_name('board-tab-bar-compact');
                this._viewSwitcher.x_expand = false;
                for (const btn of this._tabButtonList)
                    btn.x_expand = false;

                this._headerTopRow.add_child(this._viewSwitcher);
                this._headerTopRow.add_child(this._spacerBin);
                this._headerTopRow.add_child(this._actionsBox);
            } else {
                this._viewSwitcher.add_style_class_name('board-tab-bar-compact');
                this._viewSwitcher.x_expand = true;
                for (const btn of this._tabButtonList)
                    btn.x_expand = true;

                this._headerTopRow.add_child(this._spacerBin);
                this._headerTopRow.add_child(this._actionsBox);
                this._header.add_child(this._viewSwitcher);
            }
        }

        this._syncViewsLayout(contentWidth, contentHeight, posChanged);
    }

    _setActiveTab(tabId, focusSearch) {
        this._tooltips.hide();
        this._disarmClear();

        const prevView = this._views[this._activeTab];
        if (prevView && this._activeTab !== tabId)
            prevView.onHidden();

        this._activeTab = tabId;

        for (const [id, btn] of this._tabButtons.entries()) {
            if (id === tabId)
                btn.add_style_class_name('board-mode-tab-active');
            else
                btn.remove_style_class_name('board-mode-tab-active');
        }

        const activeIdx = TAB_ORDER.indexOf(tabId);
        this._tabDividers.forEach((divider, i) => {
            const adjacentToActive = activeIdx === i || activeIdx === i + 1;
            divider.opacity = adjacentToActive ? 0 : 255;
        });

        for (const [id, view] of Object.entries(this._views))
            view.actor.visible = id === tabId;

        this._clearBtn.accessible_name = this._getClearMeta().label;

        const activeView = this._views[tabId];
        if (this._isOpen && activeView) {
            activeView.onShown();
            if (focusSearch)
                activeView.focusSearch();
        }
    }

    _getEdgeMargin() {
        return Math.max(0, Math.min(48, this._settings.get_int('edge-margin')));
    }

    _syncFlushStyle(pos) {
        const isFlush = pos !== 'floating' && this._getEdgeMargin() === 0;
        for (const cls of FLUSH_CLASSES)
            this._drawer.remove_style_class_name(cls);
        if (isFlush) {
            this._drawer.add_style_class_name('board-drawer-flush');
            this._drawer.add_style_class_name(`board-drawer-flush-${pos}`);
        }
    }

    _clampFloatingRect(workArea, x, y, width, height) {
        const maxW = Math.min(FLOATING_MAX_W, Math.max(FLOATING_MIN_W, workArea.width - FLOATING_PAD * 2));
        const maxH = Math.min(FLOATING_MAX_H, Math.max(FLOATING_MIN_H, workArea.height - FLOATING_PAD * 2));
        const w = Math.round(Math.max(FLOATING_MIN_W, Math.min(maxW, width)));
        const h = Math.round(Math.max(FLOATING_MIN_H, Math.min(maxH, height)));
        const minX = workArea.x + FLOATING_PAD;
        const maxX = Math.max(minX, workArea.x + workArea.width - w - FLOATING_PAD);
        const minY = workArea.y + FLOATING_PAD;
        const maxY = Math.max(minY, workArea.y + workArea.height - h - FLOATING_PAD);
        return {
            x: Math.round(Math.max(minX, Math.min(maxX, x))),
            y: Math.round(Math.max(minY, Math.min(maxY, y))),
            width: w,
            height: h,
        };
    }

    _captureFloatingAnchor() {
        const [px, py] = global.get_pointer();
        const monitor = getMonitorForPoint(px, py);
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const rect = this._clampFloatingRect(
            workArea,
            px - 24,
            py + 12,
            this._settings.get_int('floating-width'),
            this._settings.get_int('floating-height')
        );
        this._floatingAnchor = { monitorIndex: monitor.index, x: rect.x, y: rect.y };
    }

    _computeDrawerGeometry(override = null) {
        const pos = this._settings.get_string('dock-position');

        if (pos === 'floating') {
            const monitorIndex = this._floatingAnchor?.monitorIndex ??
                (Main.layoutManager.currentMonitor
                    ? Main.layoutManager.currentMonitor.index
                    : Main.layoutManager.primaryIndex);
            const monitor = Main.layoutManager.monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
            const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            const rawW = override?.width ?? this._settings.get_int('floating-width');
            const rawH = override?.height ?? this._settings.get_int('floating-height');
            const rawX = override?.x ?? this._floatingAnchor?.x ?? (workArea.x + Math.round((workArea.width - rawW) / 2));
            const rawY = override?.y ?? this._floatingAnchor?.y ?? (workArea.y + Math.round((workArea.height - rawH) / 2));
            const rect = this._clampFloatingRect(workArea, rawX, rawY, rawW, rawH);
            return { monitor, workArea, pos, ...rect, slideX: 0, slideY: 12 };
        }

        const monitorIndex = Main.layoutManager.currentMonitor
            ? Main.layoutManager.currentMonitor.index
            : Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);

        const margin = this._getEdgeMargin();
        const configuredSize = override?.size ?? this._settings.get_int('drawer-size');

        let x, y, width, height, slideX = 0, slideY = 0;

        if (pos === 'top') {
            height = Math.min(Math.max(configuredSize, 320), Math.floor(workArea.height * 0.65));
            width = Math.max(320, workArea.width - margin * 2);
            x = workArea.x + margin;
            y = workArea.y + margin;
            slideY = -28;
        } else if (pos === 'left') {
            width = Math.min(Math.max(configuredSize, 360), Math.floor(workArea.width * 0.60));
            height = Math.max(280, workArea.height - margin * 2);
            x = workArea.x + margin;
            y = workArea.y + margin;
            slideX = -28;
        } else if (pos === 'right') {
            width = Math.min(Math.max(configuredSize, 360), Math.floor(workArea.width * 0.60));
            height = Math.max(280, workArea.height - margin * 2);
            x = workArea.x + workArea.width - width - margin;
            y = workArea.y + margin;
            slideX = 28;
        } else {
            height = Math.min(Math.max(configuredSize, 320), Math.floor(workArea.height * 0.65));
            width = Math.max(320, workArea.width - margin * 2);
            x = workArea.x + margin;
            y = workArea.y + workArea.height - height - margin;
            slideY = 28;
        }

        return { monitor, workArea, pos, x, y, width, height, slideX, slideY };
    }

    _positionResizeHandles(pos, x, y, width, height) {
        if (pos === 'floating') {
            this._resizeHandle.visible = false;
            const t = 8;
            const halfT = 4;
            const c = 12;
            const inset = c - halfT;
            const rects = {
                n: [x + inset, y - halfT, Math.max(20, width - inset * 2), t],
                s: [x + inset, y + height - halfT, Math.max(20, width - inset * 2), t],
                w: [x - halfT, y + inset, t, Math.max(20, height - inset * 2)],
                e: [x + width - halfT, y + inset, t, Math.max(20, height - inset * 2)],
                nw: [x - halfT, y - halfT, c, c],
                ne: [x + width + halfT - c, y - halfT, c, c],
                sw: [x - halfT, y + height + halfT - c, c, c],
                se: [x + width + halfT - c, y + height + halfT - c, c, c],
            };
            for (const { edge, actor } of this._floatingHandles) {
                const [hx, hy, hw, hh] = rects[edge.id];
                actor.visible = true;
                actor.set_position(hx, hy);
                actor.set_size(hw, hh);
            }
            return;
        }

        for (const { actor } of this._floatingHandles)
            actor.visible = false;
        this._resizeHandle.visible = true;

        const hitThickness = 10;
        const inset = 16;

        if (pos === 'bottom') {
            this._resizeHandle.set_position(x + inset, y - Math.floor(hitThickness / 2));
            this._resizeHandle.set_size(Math.max(60, width - inset * 2), hitThickness);
        } else if (pos === 'top') {
            this._resizeHandle.set_position(x + inset, y + height - Math.floor(hitThickness / 2));
            this._resizeHandle.set_size(Math.max(60, width - inset * 2), hitThickness);
        } else if (pos === 'left') {
            this._resizeHandle.set_position(x + width - Math.floor(hitThickness / 2), y + inset);
            this._resizeHandle.set_size(hitThickness, Math.max(60, height - inset * 2));
        } else {
            this._resizeHandle.set_position(x - Math.floor(hitThickness / 2), y + inset);
            this._resizeHandle.set_size(hitThickness, Math.max(60, height - inset * 2));
        }
    }

    _applyLiveGeometry(pos, x, y, width, height) {
        this._drawer.set_position(x, y);
        this._drawer.set_size(width, height);
        this._blurBg.set_position(x, y);
        this._blurBg.set_size(width, height);
        this._blurController.updateGeometry(width, height);
        this._positionResizeHandles(pos, x, y, width, height);
    }

    _startPointerOp(op, onMotion) {
        this._endPointerOp(false);
        this._tooltips.hide();
        this._views[this._activeTab].closePopups();
        this._pointerOp = op;

        this._pointerMotionId = this._container.connect('motion-event', (_actor, motionEvent) => {
            if (!this._pointerOp)
                return Clutter.EVENT_PROPAGATE;
            onMotion(motionEvent);
            return Clutter.EVENT_STOP;
        });

        this._pointerReleaseId = this._container.connect('button-release-event', () => {
            this._endPointerOp(true);
            return Clutter.EVENT_STOP;
        });
    }

    _endPointerOp(commit) {
        if (this._pointerMotionId) {
            this._container.disconnect(this._pointerMotionId);
            this._pointerMotionId = 0;
        }
        if (this._pointerReleaseId) {
            this._container.disconnect(this._pointerReleaseId);
            this._pointerReleaseId = 0;
        }
        const op = this._pointerOp;
        if (!op)
            return;

        if (op.mode === 'dock-resize') {
            this._resizeHandle.remove_style_class_name('board-resize-handle-active');
            if (commit && op.liveSize !== null && op.liveSize !== this._settings.get_int('drawer-size'))
                this._settings.set_int('drawer-size', op.liveSize);
            this._pointerOp = null;
            if (commit)
                this._positionDrawer(false);
        } else if (op.mode === 'floating-resize') {
            if (commit && op.liveSize) {
                const { width, height } = op.liveSize;
                if (width !== this._settings.get_int('floating-width'))
                    this._settings.set_int('floating-width', width);
                if (height !== this._settings.get_int('floating-height'))
                    this._settings.set_int('floating-height', height);
            }
            this._pointerOp = null;
            if (commit) {
                this._applyPositionLayout();
                this._positionDrawer(false);
            }
        } else {
            this._pointerOp = null;
            if (op.mode === 'floating-move') {
                this._spacerBin.set_cursor_type(
                    this._settings.get_string('dock-position') === 'floating'
                        ? Clutter.CursorType.GRAB
                        : Clutter.CursorType.DEFAULT
                );
            }
        }
    }

    _beginDockedResize(event) {
        const pos = this._settings.get_string('dock-position');
        const isHorizontal = pos === 'bottom' || pos === 'top';
        const [px, py] = event.get_coords();
        const geom = this._computeDrawerGeometry();
        const startCoord = isHorizontal ? py : px;
        const startSize = isHorizontal ? geom.height : geom.width;

        this._resizeHandle.add_style_class_name('board-resize-handle-active');
        const op = { mode: 'dock-resize', liveSize: startSize };

        this._startPointerOp(op, motionEvent => {
            const [mx, my] = motionEvent.get_coords();
            let delta = 0;
            if (pos === 'bottom')
                delta = startCoord - my;
            else if (pos === 'top')
                delta = my - startCoord;
            else if (pos === 'left')
                delta = mx - startCoord;
            else
                delta = startCoord - mx;

            const maxAllowed = isHorizontal
                ? Math.floor(geom.workArea.height * 0.65)
                : Math.floor(geom.workArea.width * 0.60);
            const minAllowed = isHorizontal ? 320 : 360;
            const nextSize = Math.round(
                Math.max(minAllowed, Math.min(Math.min(maxAllowed, 1000), startSize + delta))
            );

            op.liveSize = nextSize;
            const nextGeom = this._computeDrawerGeometry({ size: nextSize });
            this._applyLiveGeometry(nextGeom.pos, nextGeom.x, nextGeom.y, nextGeom.width, nextGeom.height);
        });
    }

    _beginFloatingResize(edge, event) {
        const [startPx, startPy] = event.get_coords();
        const geom = this._computeDrawerGeometry();
        const wa = geom.workArea;
        const startRight = geom.x + geom.width;
        const startBottom = geom.y + geom.height;
        const op = {
            mode: 'floating-resize',
            liveSize: { width: geom.width, height: geom.height },
        };

        this._startPointerOp(op, motionEvent => {
            const [mx, my] = motionEvent.get_coords();
            const deltaX = mx - startPx;
            const deltaY = my - startPy;

            let newX = geom.x;
            let newY = geom.y;
            let newW = geom.width;
            let newH = geom.height;

            if (edge.dx > 0) {
                const maxW = Math.min(FLOATING_MAX_W, wa.x + wa.width - FLOATING_PAD - geom.x);
                newW = Math.round(Math.max(FLOATING_MIN_W, Math.min(maxW, geom.width + deltaX)));
            } else if (edge.dx < 0) {
                const maxW = Math.min(FLOATING_MAX_W, startRight - (wa.x + FLOATING_PAD));
                newW = Math.round(Math.max(FLOATING_MIN_W, Math.min(maxW, geom.width - deltaX)));
                newX = startRight - newW;
            }

            if (edge.dy > 0) {
                const maxH = Math.min(FLOATING_MAX_H, wa.y + wa.height - FLOATING_PAD - geom.y);
                newH = Math.round(Math.max(FLOATING_MIN_H, Math.min(maxH, geom.height + deltaY)));
            } else if (edge.dy < 0) {
                const maxH = Math.min(FLOATING_MAX_H, startBottom - (wa.y + FLOATING_PAD));
                newH = Math.round(Math.max(FLOATING_MIN_H, Math.min(maxH, geom.height - deltaY)));
                newY = startBottom - newH;
            }

            this._floatingAnchor = { monitorIndex: geom.monitor.index, x: newX, y: newY };
            op.liveSize = { width: newW, height: newH };
            this._applyLiveGeometry('floating', newX, newY, newW, newH);
        });
    }

    _beginFloatingMove(event) {
        const [startPx, startPy] = event.get_coords();
        const geom = this._computeDrawerGeometry();
        this._spacerBin.set_cursor_type(Clutter.CursorType.GRABBING);
        const op = { mode: 'floating-move' };

        this._startPointerOp(op, motionEvent => {
            const [mx, my] = motionEvent.get_coords();
            const mon = getMonitorForPoint(mx, my);
            const wa = Main.layoutManager.getWorkAreaForMonitor(mon.index);
            const rect = this._clampFloatingRect(
                wa,
                geom.x + (mx - startPx),
                geom.y + (my - startPy),
                geom.width,
                geom.height
            );
            this._floatingAnchor = { monitorIndex: mon.index, x: rect.x, y: rect.y };
            this._applyLiveGeometry('floating', rect.x, rect.y, rect.width, rect.height);
        });
    }

    _positionDrawer(animateIn) {
        const { pos, x, y, width, height, slideX, slideY } = this._computeDrawerGeometry();

        this._syncViewsLayout(Math.max(260, width - 24), Math.max(200, height - 24));

        this._container.set_position(0, 0);
        this._container.set_size(global.stage.width, global.stage.height);

        this._overlayLayer.set_position(0, 0);
        this._overlayLayer.set_size(global.stage.width, global.stage.height);

        this._backdrop.set_position(0, 0);
        this._backdrop.set_size(global.stage.width, global.stage.height);

        for (const actor of [this._drawer, this._blurBg]) {
            actor.set_size(width, height);
            actor.remove_all_transitions();
        }
        this._blurController.updateGeometry(width, height);
        this._positionResizeHandles(pos, x, y, width, height);

        const useMotion = animateIn && !isReducedMotionEnabled();
        for (const actor of [this._drawer, this._blurBg]) {
            if (useMotion) {
                actor.set_position(x + slideX, y + slideY);
                actor.opacity = 0;
                actor.ease({
                    x,
                    y,
                    opacity: 255,
                    duration: 170,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else {
                actor.set_position(x, y);
                actor.opacity = 255;
            }
        }
    }

    open(tabId = null) {
        if (tabId && this._views[tabId])
            this._setActiveTab(tabId, false);

        if (this._isOpen) {
            const view = this._views[this._activeTab];
            if (view) {
                view.onShown();
                view.focusSearch();
            }
            return;
        }

        // Capture currently focused window BEFORE pushing modal so we can restore focus cleanly on paste
        this._previousWindow = global.display.focus_window;
        if (global.stage.get_key_focus() !== null)
            global.stage.set_key_focus(null);

        this._isOpen = true;
        if (this._settings.get_string('dock-position') === 'floating')
            this._captureFloatingAnchor();
        this._blurController.sync();
        this._applyPositionLayout();
        this._container.visible = true;
        this._positionDrawer(true);

        try {
            this._grab = Main.pushModal(this._container, {
                actionMode: Shell.ActionMode.POPUP,
            });
        } catch (e) {
            console.error(`[Motherboard] Failed to grab modal: ${e.message}`);
            this._grab = null;
        }

        const view = this._views[this._activeTab];
        if (view) {
            view.onShown();
            view.focusSearch();
        }
    }

    close({ immediate = false, restoreFocus = false } = {}) {
        if (!this._isOpen)
            return;

        this._endPointerOp(false);
        this._disarmClear();
        this._qrOverlay.close(false);
        this._shortcutsOverlay.close(false);
        this._isOpen = false;
        this._tooltips.hide();

        const useMotion = !immediate && !isReducedMotionEnabled();
        if (!useMotion) {
            this._drawer.remove_all_transitions();
            this._blurBg.remove_all_transitions();
            this._container.visible = false;
        }

        // Clear stage focus before AND after popModal so Mutter delivers wl_keyboard.enter back to the app!
        global.stage.set_key_focus(null);

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        global.stage.set_key_focus(null);

        const activeView = this._views[this._activeTab];
        if (activeView)
            activeView.onHidden();

        // Reset searches, filters, and tab unless "Remember State" is enabled
        if (!this._settings.get_boolean('remember-state')) {
            for (const view of Object.values(this._views))
                view.resetState();
            if (this._activeTab !== 'clipboard')
                this._setActiveTab('clipboard', false);
        }

        if (restoreFocus && this._previousWindow && this._previousWindow.get_compositor_private() && !this._previousWindow.has_focus())
            this._previousWindow.activate(global.display.get_current_time_roundtrip());

        if (!useMotion) {
            this._floatingAnchor = null;
            return;
        }

        const { x, y, slideX, slideY } = this._computeDrawerGeometry();
        this._floatingAnchor = null;
        this._blurBg.ease({
            x: x + Math.round(slideX * 0.5),
            y: y + Math.round(slideY * 0.5),
            opacity: 0,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });
        this._drawer.ease({
            x: x + Math.round(slideX * 0.5),
            y: y + Math.round(slideY * 0.5),
            opacity: 0,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isOpen)
                    this._container.visible = false;
            },
        });
    }

    toggle(tabId = null) {
        if (this._isOpen && (!tabId || tabId === this._activeTab))
            this.close();
        else
            this.open(tabId || this._activeTab);
    }

    showToast(message, durationMs = 1800) {
        if (!message)
            return;
        this._toastLabel.set_text(message);
        this._toastLabel.visible = true;

        if (this._toastTimeoutId) {
            GLib.Source.remove(this._toastTimeoutId);
            this._toastTimeoutId = 0;
        }
        this._toastTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, durationMs, () => {
            this._toastTimeoutId = 0;
            this._toastLabel.visible = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _getFocusZones() {
        const activeView = this._views[this._activeTab];
        const zones = [
            {
                id: 'mode-tabs',
                contains: actor => this._tabButtonList.includes(actor),
                focus: () => this._tabButtons.get(this._activeTab).grab_key_focus(),
            },
            {
                id: 'search',
                contains: actor => activeView.isSearchFocused(actor),
                focus: () => activeView.focusSearch(),
            },
            {
                id: 'subtabs',
                contains: actor => activeView.isSubTabFocused(actor),
                focus: () => activeView.focusSubTabs(),
            },
        ];

        if (activeView.hasItems()) {
            zones.push({
                id: 'items',
                contains: actor => activeView.isItemFocused(actor),
                focus: () => activeView.focusItems(),
            });
        }

        zones.push({
            id: 'actions',
            contains: actor => this._actionButtonList.includes(actor),
            focus: () => this._actionButtonList.find(b => b.visible)?.grab_key_focus(),
        });

        return zones;
    }

    _cycleFocusZone(direction) {
        const zones = this._getFocusZones();
        if (zones.length === 0)
            return;

        const focused = global.stage.get_key_focus();
        const curIdx = zones.findIndex(z => z.contains(focused));
        const nextIdx = curIdx === -1
            ? 0
            : (curIdx + direction + zones.length) % zones.length;

        zones[nextIdx].focus();
    }

    _handleHeaderKeyNav(symbol) {
        const focused = global.stage.get_key_focus();

        const tabIdx = this._tabButtonList.indexOf(focused);
        if (tabIdx !== -1) {
            if (symbol === Clutter.KEY_Right || symbol === Clutter.KEY_Left) {
                const dir = symbol === Clutter.KEY_Right ? 1 : -1;
                const next = (tabIdx + dir + this._tabButtonList.length) % this._tabButtonList.length;
                this._tabButtonList[next].grab_key_focus();
                this._setActiveTab(TAB_ORDER[next], false);
                return true;
            }
            if (symbol === Clutter.KEY_Down) {
                this._views[this._activeTab].focusSearch();
                return true;
            }
        }

        const visibleActions = this._actionButtonList.filter(b => b.visible);
        const actIdx = visibleActions.indexOf(focused);
        if (actIdx !== -1) {
            if (symbol === Clutter.KEY_Right || symbol === Clutter.KEY_Left) {
                const dir = symbol === Clutter.KEY_Right ? 1 : -1;
                const next = (actIdx + dir + visibleActions.length) % visibleActions.length;
                visibleActions[next].grab_key_focus();
                return true;
            }
            if (symbol === Clutter.KEY_Down) {
                this._views[this._activeTab].focusSearch();
                return true;
            }
        }

        return false;
    }

    _toggleShortcutsOverlay() {
        this._tooltips.hide();
        this._qrOverlay.close(false);
        this._views[this._activeTab].closePopups();
        const prevFocus = global.stage.get_key_focus();
        this._shortcutsOverlay.toggle(() => {
            if (prevFocus && prevFocus.get_stage())
                prevFocus.grab_key_focus();
            else
                this._views[this._activeTab].focusSearch();
        });
    }

    _onCapturedKeyPress(symbol, state) {
        const altHeld = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const ctrlHeld = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const shiftHeld = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

        if (symbol === Clutter.KEY_F1 ||
            (ctrlHeld && (symbol === Clutter.KEY_question || (shiftHeld && symbol === Clutter.KEY_slash)))) {
            this._toggleShortcutsOverlay();
            return Clutter.EVENT_STOP;
        }

        if (this._shortcutsOverlay.isOpen || this._qrOverlay.isOpen)
            return Clutter.EVENT_PROPAGATE;

        if (altHeld && !ctrlHeld) {
            let tabIdx = ALT_TAB_KEYS.indexOf(symbol);
            if (tabIdx === -1)
                tabIdx = ALT_KP_TAB_KEYS.indexOf(symbol);
            if (tabIdx !== -1) {
                this._tooltips.hide();
                this._setActiveTab(TAB_ORDER[tabIdx], true);
                return Clutter.EVENT_STOP;
            }
        }

        if (ctrlHeld && (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab)) {
            this._tooltips.hide();
            const dir = (symbol === Clutter.KEY_ISO_Left_Tab || shiftHeld) ? -1 : 1;
            const idx = (TAB_ORDER.indexOf(this._activeTab) + dir + TAB_ORDER.length) % TAB_ORDER.length;
            this._setActiveTab(TAB_ORDER[idx], true);
            return Clutter.EVENT_STOP;
        }

        if (ctrlHeld && !altHeld && (symbol === Clutter.KEY_f || symbol === Clutter.KEY_F)) {
            this._tooltips.hide();
            this._views[this._activeTab].closePopups();
            this._views[this._activeTab].focusSearch();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onKeyPress(event) {
        const symbol = event.get_key_symbol();
        const state = event.get_state();
        const shiftHeld = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

        this._tooltips.hide();
        if (this._qrOverlay.isOpen)
            return this._qrOverlay.handleKeyPress(symbol) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (this._shortcutsOverlay.isOpen)
            return this._shortcutsOverlay.handleKeyPress(symbol) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;

        const activeView = this._views[this._activeTab];

        // If a dropdown popover is open in the active view, let it consume navigation keys first
        if (activeView.handleDropdownKeyPress(symbol))
            return Clutter.EVENT_STOP;

        if (symbol === Clutter.KEY_Escape) {
            if (activeView.clearSearchIfFocused())
                return Clutter.EVENT_STOP;
            this.close();
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            const dir = (symbol === Clutter.KEY_ISO_Left_Tab || shiftHeld) ? -1 : 1;
            this._cycleFocusZone(dir);
            return Clutter.EVENT_STOP;
        }

        if (this._handleHeaderKeyNav(symbol))
            return Clutter.EVENT_STOP;

        if (activeView && activeView.handleKeyPress(symbol, state))
            return Clutter.EVENT_STOP;

        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        this._endPointerOp(false);
        this._disarmClear();
        this.close({ immediate: true });

        if (this._resizeHandlePressId) {
            this._resizeHandle.disconnect(this._resizeHandlePressId);
            this._resizeHandlePressId = 0;
        }
        for (const { actor, pressId } of this._floatingHandles) {
            if (pressId)
                actor.disconnect(pressId);
        }
        this._floatingHandles = [];
        if (this._headerDragPressId) {
            this._spacerBin.disconnect(this._headerDragPressId);
            this._headerDragPressId = 0;
        }
        this._previousWindow = null;

        if (this._toastTimeoutId) {
            GLib.Source.remove(this._toastTimeoutId);
            this._toastTimeoutId = 0;
        }
        if (this._shortcutPressId && this._shortcutController) {
            this._shortcutController.disconnect(this._shortcutPressId);
            this._shortcutPressId = 0;
        }
        if (this._shortcutController) {
            this._container.remove_action(this._shortcutController);
            this._shortcutController = null;
        }
        if (this._keyPressId) {
            this._container.disconnect(this._keyPressId);
            this._keyPressId = 0;
        }
        for (const id of (this._settingsSignalIds || []))
            this._settings.disconnect(id);
        this._settingsSignalIds = [];
        if (this._unsubIncognito) {
            this._unsubIncognito();
            this._unsubIncognito = null;
        }
        if (this._colorSchemeSignalId && this._interfaceSettings) {
            this._interfaceSettings.disconnect(this._colorSchemeSignalId);
            this._colorSchemeSignalId = 0;
        }
        this._interfaceSettings = null;

        for (const view of Object.values(this._views))
            view.destroy();
        this._blurController.destroy();
        this._qrOverlay.destroy();
        this._shortcutsOverlay.destroy();
        this._tooltips.destroy();

        Main.layoutManager.uiGroup.remove_child(this._container);
        this._container.destroy();
        this._tabButtons.clear();
    }
}
