// Curated offline catalog of Western ASCII emoticons and Japanese kaomoji (search keywords in data/picker-keywords/*.json).

import { clearPickerKeywords, createCatalog, loadPickerKeywords } from './contentUtils.js';

const N_ = s => s;

export const EMOTICON_CATEGORIES = [
    { id: 'all', iconName: 'view-grid-symbolic', labelKey: N_('All') },
    { id: 'recent', iconName: 'emoji-recent-symbolic', labelKey: N_('Recent') },
    { id: 'classic', iconName: 'face-plain-symbolic', labelKey: N_('Classic') },
    { id: 'happy', iconName: 'face-smile-big-symbolic', labelKey: N_('Happy') },
    { id: 'love', iconName: 'emote-love-symbolic', labelKey: N_('Love') },
    { id: 'shrug', iconName: 'face-smirk-symbolic', labelKey: N_('Shrug & Chill') },
    { id: 'sad', iconName: 'face-crying-symbolic', labelKey: N_('Sad & Sorry') },
    { id: 'angry', iconName: 'face-angry-symbolic', labelKey: N_('Angry & Flip') },
    { id: 'surprised', iconName: 'face-surprise-symbolic', labelKey: N_('Surprised') },
    { id: 'animals', iconName: 'face-monkey-symbolic', labelKey: N_('Animals') },
    { id: 'actions', iconName: 'face-cool-symbolic', labelKey: N_('Actions & Cool') },
];

const RAW_EMOTICONS = {
    classic: [
        [':)', 'smile'],
        [':-)', 'classic smile'],
        [':D', 'big grin'],
        [':-D', 'wide grin'],
        ['xD', 'laughing hard'],
        [';)', 'wink'],
        [';-)', 'classic wink'],
        [':P', 'tongue out'],
        [';P', 'wink tongue'],
        [':(', 'sad'],
        [':-(', 'classic frown'],
        [":'(", 'crying'],
        [':O', 'surprised'],
        [':/', 'skeptical'],
        [':|', 'neutral'],
        [':3', 'cat smile'],
        [':*', 'kiss'],
        ['<3', 'heart'],
        ['</3', 'broken heart'],
        ['>:)', 'mischievous'],
        ['>:(', 'angry'],
        ['O:)', 'angel'],
        ['B-)', 'sunglasses'],
        ['8-)', 'glasses'],
        ['^_^', 'joyful eyes'],
        ['-_-', 'unimpressed'],
        ['o_O', 'confused'],
        ['O_o', 'wide eyed'],
        ['T_T', 'tears'],
        ['>_<', 'cringe'],
        ['^o^', 'cheering'],
        ['=^.^=', 'classic cat'],
    ],
    happy: [
        ['(◕‿◕)', 'happy'],
        ['(＾▽＾)', 'grinning'],
        ['(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧', 'sparkles magic'],
        ['ヽ(・∀・)ﾉ', 'arms up cheer'],
        ['٩(◕‿◕｡)۶', 'celebrate'],
        ['(☆▽☆)', 'starry eyes'],
        ['(*^▽^*)', 'blushing smile'],
        ['(≧◡≦)', 'delighted'],
        ['(ᵔᴥᵔ)', 'happy bear'],
        ['╰(*°▽°*)╯', 'overjoyed'],
        ['(๑˃ᴗ˂)ﻭ', 'victory'],
        ['(✿◠‿◠)', 'flower smile'],
        ['(o^▽^o)', 'cheerful'],
        ['ヽ(´▽`)/', 'hooray'],
        ['( ´ ▽ ` )ﾉ', 'friendly wave'],
        ['(｡◕‿◕｡)', 'sweet smile'],
        ['(^◡^)', 'gentle smile'],
        ['(◠‿◠)', 'content'],
        ['(ﾉ´ヮ`)ﾉ*: ･ﾟ', 'magic toss'],
        ['♪(┌・。・)┌', 'dancing'],
        ['(〜￣▽￣)〜', 'grooving'],
        ['(*≧ω≦*)', 'giggling'],
    ],
    love: [
        ['(づ｡◕‿‿◕｡)づ', 'big hug'],
        ['(♡˙︶˙♡)', 'in love'],
        ['(´∀｀)♡', 'fond'],
        ['( ˘ ³˘)♥', 'blowing kiss'],
        ['(◍•ᴗ•◍)❤', 'warm heart'],
        ['♡(ŐωŐ人)', 'adoring'],
        ['(｡♥‿♥｡)', 'heart eyes'],
        ['(っ´ω`)ﾉ(╥ω╥)', 'comfort hug'],
        ['(づ￣ ³￣)づ', 'kiss hug'],
        ['(*˘︶˘*).｡.:*♡', 'dreamy love'],
        ['(♡°▽°♡)', 'smitten'],
        ['( ˘ ³˘)♥', 'sweet kiss'],
        ['(っ˘з(˘⌣˘ )', 'couple kiss'],
        ['(ɔ◔‿◔)ɔ ♥', 'giving heart'],
        ['♡〜٩( ╹▿╹ )۶〜♡', 'floating hearts'],
        ['(ﾉ´ з `)ノ', 'kiss send'],
    ],
    shrug: [
        ['¯\\_(ツ)_/¯', 'shrug'],
        ['┐(￣ヘ￣)┌', 'kaomoji shrug'],
        ['¯\\_( ͡° ͜ʖ ͡°)_/¯', 'lenny shrug'],
        ['(¬_¬)', 'side eye'],
        ['(￣ω￣)', 'smug chill'],
        ['(─‿─)', 'peaceful'],
        ['(-_-) zzz', 'sleeping'],
        ['(￣o￣) . z Z', 'fast asleep'],
        ['(￣ー￣)', 'poker face'],
        ['(˘▾˘~)', 'vibe'],
        ['( ˘ω˘ )', 'serene'],
        ['╮(╯▽╰)╭', 'oh well'],
        ['( ´_ゝ`)', 'indifferent'],
        ['(￣▽￣)ノ', 'casual bye'],
        ['(－‸ლ)', 'facepalm'],
        ['(ノ_<。)', 'oops'],
    ],
    sad: [
        ['(ಥ﹏ಥ)', 'crying hard'],
        ['(っ˘̩╭╮˘̩)っ', 'need a hug'],
        ['(；へ：)', 'holding tears'],
        ['(╯︵╰,)', 'downcast'],
        ['(｡•́︿•̀｡)', 'pouting sad'],
        ['(｡╯︵╰｡)', 'tearful'],
        ['m(_ _)m', 'deep bow sorry'],
        ['(人 •͈ᴗ•͈)', 'please'],
        ['(╥﹏╥)', 'sobbing'],
        ['(っ- ‸ – ς)', 'exhausted'],
        ['(×_×)', 'knocked out'],
        ['(；一_一)', 'awkward'],
        ['(｡ŏ﹏ŏ)', 'worried'],
        ['(ノД`)・゜・。', 'bawling'],
        ['(ಥ_ಥ)', 'teary eyes'],
        ['(´；ω；`)', 'sniffle'],
    ],
    angry: [
        ['(╯°□°)╯︵ ┻━┻', 'table flip'],
        ['┬─┬ノ( º _ ºノ)', 'put table back'],
        ['┻━┻ ︵ヽ(`Д´)ﾉ︵ ┻━┻', 'double table flip'],
        ['(╬ಠ益ಠ)', 'furious'],
        ["(ง'̀-'́)ง", 'fighting'],
        ['ಠ_ಠ', 'disapproval'],
        ['(¬_¬")', 'annoyed'],
        ['(ノಠ益ಠ)ノ彡┻━┻', 'angry flip'],
        ['(╬ Ò﹏Ó)', 'grumpy'],
        ['(ง •̀_•́)ง', 'determined'],
        ['(メ` ﾛ ´)', 'shouting'],
        ['(ಠ_ಠ)', 'judging'],
        ['(凸ಠ益ಠ)凸', 'rage'],
        ['(；￣Д￣)', 'shocked mad'],
        ['(｀へ´)', 'huff'],
        ['(ノ｀Д´)ノ', 'throw hands'],
    ],
    surprised: [
        ['(⊙_⊙)', 'wide eyed'],
        ['(°ロ°) !', 'gasp'],
        ['(・_・;)', 'nervous sweat'],
        ['¯\\(°_o)/¯', 'confused shrug'],
        ['(⊙_☉)', 'startled'],
        ['(ﾟДﾟ;)', 'panicking'],
        ['(・_・?)', 'questioning'],
        ['(o_O)', 'confused'],
        ['(ﾟoﾟ)', 'oh'],
        ['∑(O_O;)', 'shock'],
        ['(°o°)', 'amazed'],
        ['(◎_◎;)', 'stunned'],
        ['(⊙.☉)7', 'huh'],
        ['(・◇・)', 'blank'],
    ],
    animals: [
        ['ʕ•ᴥ•ʔ', 'bear'],
        ['(=^･ω･^=)', 'cat'],
        ['(=^-ω-^=)', 'happy cat'],
        ['ฅ^•ﻌ•^ฅ', 'cat paws'],
        ['▼・ᴥ・▼', 'dog'],
        ['(•ө•)♡', 'bird love'],
        ['(ᵔᴥᵔ)', 'puppy smile'],
        ['くコ:彡', 'squid'],
        ['><(((º>', 'fish'],
        ['ʕ •́؈•̀ ₎', 'confused bear'],
        ['(・⊝・)', 'penguin'],
        ['(・∀・)ノ', 'rabbit wave'],
        ['/(•ㅅ•)\\', 'bunny'],
        ['(>^.^<)', 'kitten'],
        ['(^(I)^)', 'koala'],
        ['(⓿_⓿)', 'owl'],
    ],
    actions: [
        ['( ͡° ͜ʖ ͡°)', 'lenny face'],
        ['(⌐■_■)', 'deal with it'],
        ['( •_•)>⌐■-■', 'putting on shades'],
        ['(☞ﾟヮﾟ)☞', 'finger guns right'],
        ['☜(ﾟヮﾟ☜)', 'finger guns left'],
        ['ᕕ( ᐛ )ᕗ', 'happy strut'],
        ['┗(｀ー´)┓', 'victory dance'],
        ['(っ◔◡◔)っ', 'offering'],
        ['┌(▀Ĺ̯▀)┐', 'cool dance'],
        ['(ﾉ≧∀≦)ﾉ', 'excited jump'],
        ['( •_•)σ', 'pointing'],
        ['(ง ื▿ ื)ว', 'sneaky walk'],
        ['( ﾟдﾟ)つ Bye', 'bye'],
        ['( ^_^)／', 'cheers wave'],
        ['(o´▽`o)ﾉ', 'hi there'],
        ['(╭ರ_•́)', 'monocle'],
    ],
};

let _catalog = null;
let _loadGeneration = 0;

export function isEmoticonDataLoaded() {
    return _catalog !== null;
}

export async function loadEmoticonData(extensionPath) {
    if (_catalog)
        return;
    const gen = _loadGeneration;
    const keywords = await loadPickerKeywords(extensionPath);
    if (!keywords || gen !== _loadGeneration || _catalog)
        return;
    _catalog = createCatalog(RAW_EMOTICONS, 'text', keywords);
}

export function clearEmoticonData() {
    _loadGeneration++;
    _catalog = null;
    clearPickerKeywords();
}

export const getAllEmoticons = () => (_catalog ? _catalog.getAll() : []);
export const getCategoryEmoticons = categoryId => (_catalog ? _catalog.getByCategory(categoryId) : []);
export const searchEmoticons = query => (_catalog ? _catalog.search(query) : []);
