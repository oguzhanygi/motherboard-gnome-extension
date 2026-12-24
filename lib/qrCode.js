// Pure-JS ISO/IEC 18004 QR Code encoder (byte mode, UTF-8, ECC Level M, Versions 1-26).

const TEXT_ENCODER = new TextEncoder();

const MAX_QR_BYTES = 1000;

// ISO/IEC 18004 Table 9 for Error Correction Level M, Versions 1-26:
// [ecCodewordsPerBlock, totalBlocks]
const ECC_M_TABLE = [
    null,
    [10, 1], [16, 1], [26, 1], [18, 2], [24, 2],
    [16, 4], [18, 4], [22, 4], [22, 5], [26, 5],
    [30, 5], [22, 8], [22, 9], [24, 9], [24, 10],
    [28, 10], [28, 11], [26, 13], [26, 14], [26, 16],
    [26, 17], [28, 17], [28, 18], [28, 20], [28, 21],
    [28, 23],
];

const ECC_M_FORMAT_BITS = 0; // 0b00

function getTotalCodewords(version) {
    let rawBits = (16 * version + 128) * version + 64;
    if (version >= 2) {
        const numAlign = Math.floor(version / 7) + 2;
        rawBits -= (25 * numAlign - 10) * numAlign - 55;
        if (version >= 7)
            rawBits -= 36;
    }
    return Math.floor(rawBits / 8);
}

function getDataCapacityBytes(version) {
    const [ecPerBlock, numBlocks] = ECC_M_TABLE[version];
    const totalDataCodewords = getTotalCodewords(version) - ecPerBlock * numBlocks;
    // Byte mode header: 4 bits mode + (8 or 16) bits length
    const headerBits = 4 + (version < 10 ? 8 : 16);
    return Math.floor((totalDataCodewords * 8 - headerBits) / 8);
}

function getAlignmentPositions(version) {
    if (version === 1)
        return [];
    const numAlign = Math.floor(version / 7) + 2;
    const step = version === 32
        ? 26
        : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
    const result = [6];
    for (let pos = version * 4 + 10; result.length < numAlign; pos -= step)
        result.splice(1, 0, pos);
    return result;
}

function gfMultiply(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >>> 7) * 0x11d);
        z ^= ((y >>> i) & 1) * x;
    }
    return z;
}

function rsDivisor(degree) {
    const result = new Uint8Array(degree);
    result[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
        for (let j = 0; j < degree; j++) {
            result[j] = gfMultiply(result[j], root);
            if (j + 1 < degree)
                result[j] ^= result[j + 1];
        }
        root = gfMultiply(root, 0x02);
    }
    return result;
}

function rsRemainder(data, divisor) {
    const result = new Uint8Array(divisor.length);
    for (const b of data) {
        const factor = b ^ result[0];
        result.copyWithin(0, 1);
        result[result.length - 1] = 0;
        for (let i = 0; i < divisor.length; i++)
            result[i] ^= gfMultiply(divisor[i], factor);
    }
    return result;
}

function encodeDataCodewords(bytes, version) {
    const [ecPerBlock, numBlocks] = ECC_M_TABLE[version];
    const dataCap = getTotalCodewords(version) - ecPerBlock * numBlocks;

    const bits = [];
    const pushBits = (val, len) => {
        for (let i = len - 1; i >= 0; i--)
            bits.push((val >>> i) & 1);
    };

    // Byte mode indicator (0100) + character count + payload bytes
    pushBits(0b0100, 4);
    pushBits(bytes.length, version < 10 ? 8 : 16);
    for (const b of bytes)
        pushBits(b, 8);

    // Terminator (up to 4 zero bits) and byte alignment
    const totalBits = dataCap * 8;
    const terminator = Math.min(4, totalBits - bits.length);
    for (let i = 0; i < terminator; i++)
        bits.push(0);
    while (bits.length % 8 !== 0)
        bits.push(0);

    // Pad with alternating 0xEC / 0x11 codewords
    const dataCodewords = new Uint8Array(dataCap);
    const byteCount = bits.length / 8;
    for (let i = 0; i < byteCount; i++) {
        let v = 0;
        for (let b = 0; b < 8; b++)
            v = (v << 1) | bits[i * 8 + b];
        dataCodewords[i] = v;
    }
    for (let i = byteCount, pad = 0xec; i < dataCap; i++, pad = pad === 0xec ? 0x11 : 0xec)
        dataCodewords[i] = pad;

    return dataCodewords;
}

function addEccAndInterleave(data, version) {
    const [ecPerBlock, numBlocks] = ECC_M_TABLE[version];
    const rawCodewords = getTotalCodewords(version);
    const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
    const shortBlockLen = Math.floor(rawCodewords / numBlocks);

    const blocks = [];
    const divisor = rsDivisor(ecPerBlock);
    let offset = 0;

    for (let i = 0; i < numBlocks; i++) {
        const dataLen = shortBlockLen - ecPerBlock + (i < numShortBlocks ? 0 : 1);
        const dat = data.subarray(offset, offset + dataLen);
        offset += dataLen;
        const ecc = rsRemainder(dat, divisor);
        blocks.push({ dat, ecc });
    }

    const result = new Uint8Array(rawCodewords);
    let out = 0;
    const maxDataLen = shortBlockLen - ecPerBlock + (numShortBlocks < numBlocks ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
        for (const blk of blocks) {
            if (i < blk.dat.length)
                result[out++] = blk.dat[i];
        }
    }
    for (let i = 0; i < ecPerBlock; i++) {
        for (const blk of blocks)
            result[out++] = blk.ecc[i];
    }
    return result;
}

function drawFunctionPatterns(modules, isFunction, size, version) {
    const setFn = (x, y, dark) => {
        modules[y * size + x] = dark ? 1 : 0;
        isFunction[y * size + x] = 1;
    };

    // Timing patterns
    for (let i = 0; i < size; i++) {
        setFn(6, i, i % 2 === 0);
        setFn(i, 6, i % 2 === 0);
    }

    // 3 Finder patterns + separators
    const drawFinder = (cx, cy) => {
        for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
                const x = cx + dx;
                const y = cy + dy;
                if (x < 0 || x >= size || y < 0 || y >= size)
                    continue;
                const dist = Math.max(Math.abs(dx), Math.abs(dy));
                setFn(x, y, dist !== 2 && dist !== 4);
            }
        }
    };
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    // Alignment patterns
    const alignPos = getAlignmentPositions(version);
    const numAlign = alignPos.length;
    for (let i = 0; i < numAlign; i++) {
        for (let j = 0; j < numAlign; j++) {
            if ((i === 0 && j === 0) ||
                (i === 0 && j === numAlign - 1) ||
                (i === numAlign - 1 && j === 0))
                continue;
            const cx = alignPos[i];
            const cy = alignPos[j];
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++)
                    setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            }
        }
    }

    // Reserve format information areas (values written after mask selection)
    drawFormatBits(modules, isFunction, size, 0);

    // Version information (Versions >= 7)
    if (version >= 7) {
        let rem = version;
        for (let i = 0; i < 12; i++)
            rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
        const bits = (version << 12) | rem;
        for (let i = 0; i < 18; i++) {
            const dark = ((bits >>> i) & 1) !== 0;
            const a = size - 11 + (i % 3);
            const b = Math.floor(i / 3);
            setFn(a, b, dark);
            setFn(b, a, dark);
        }
    }
}

function drawFormatBits(modules, isFunction, size, mask) {
    const data = (ECC_M_FORMAT_BITS << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++)
        rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;

    const setFn = (x, y, dark) => {
        modules[y * size + x] = dark ? 1 : 0;
        isFunction[y * size + x] = 1;
    };

    // First copy around top-left finder
    for (let i = 0; i <= 5; i++)
        setFn(8, i, ((bits >>> i) & 1) !== 0);
    setFn(8, 7, ((bits >>> 6) & 1) !== 0);
    setFn(8, 8, ((bits >>> 7) & 1) !== 0);
    setFn(7, 8, ((bits >>> 8) & 1) !== 0);
    for (let i = 9; i < 15; i++)
        setFn(14 - i, 8, ((bits >>> i) & 1) !== 0);

    // Second copy around top-right and bottom-left finders
    for (let i = 0; i < 8; i++)
        setFn(size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
    for (let i = 8; i < 15; i++)
        setFn(8, size - 15 + i, ((bits >>> i) & 1) !== 0);
    setFn(8, size - 8, true); // Always dark module
}

function drawCodewords(modules, isFunction, size, codewords) {
    let bitIdx = 0;
    const totalBits = codewords.length * 8;

    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6)
            right = 5;
        const upward = ((right + 1) & 2) === 0;
        for (let vert = 0; vert < size; vert++) {
            const y = upward ? size - 1 - vert : vert;
            for (let j = 0; j < 2; j++) {
                const x = right - j;
                const idx = y * size + x;
                if (isFunction[idx])
                    continue;
                let dark = 0;
                if (bitIdx < totalBits)
                    dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
                modules[idx] = dark;
                bitIdx++;
            }
        }
    }
}

function applyMask(modules, isFunction, size, mask) {
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const idx = y * size + x;
            if (isFunction[idx])
                continue;
            let invert = false;
            switch (mask) {
                case 0: invert = (x + y) % 2 === 0; break;
                case 1: invert = y % 2 === 0; break;
                case 2: invert = x % 3 === 0; break;
                case 3: invert = (x + y) % 3 === 0; break;
                case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
                case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
                case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
                case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
            }
            if (invert)
                modules[idx] ^= 1;
        }
    }
}

function finderPenaltyCountPatterns(runHistory) {
    const n = runHistory[1];
    if (n <= 0)
        return 0;
    const core =
        runHistory[2] === n &&
        runHistory[3] === n * 3 &&
        runHistory[4] === n &&
        runHistory[5] === n;
    if (!core)
        return 0;
    return (runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0) +
        (runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0);
}

function finderPenaltyAddHistory(currentRunLength, runHistory) {
    runHistory.pop();
    runHistory.unshift(currentRunLength);
}

function computePenaltyScore(modules, size) {
    let score = 0;

    // Rule 1 & 3 (rows)
    for (let y = 0; y < size; y++) {
        let runColor = 0;
        let runX = 0;
        const runHistory = [0, 0, 0, 0, 0, 0, 0];
        for (let x = 0; x < size; x++) {
            const color = modules[y * size + x];
            if (color === runColor) {
                runX++;
                if (runX === 5)
                    score += 3;
                else if (runX > 5)
                    score += 1;
            } else {
                finderPenaltyAddHistory(runX, runHistory);
                if (!runColor)
                    score += finderPenaltyCountPatterns(runHistory) * 40;
                runColor = color;
                runX = 1;
            }
        }
        if (runColor)
            finderPenaltyAddHistory(runX, runHistory);
        finderPenaltyAddHistory(runColor ? size : runX + size, runHistory);
        score += finderPenaltyCountPatterns(runHistory) * 40;
    }

    // Rule 1 & 3 (columns)
    for (let x = 0; x < size; x++) {
        let runColor = 0;
        let runY = 0;
        const runHistory = [0, 0, 0, 0, 0, 0, 0];
        for (let y = 0; y < size; y++) {
            const color = modules[y * size + x];
            if (color === runColor) {
                runY++;
                if (runY === 5)
                    score += 3;
                else if (runY > 5)
                    score += 1;
            } else {
                finderPenaltyAddHistory(runY, runHistory);
                if (!runColor)
                    score += finderPenaltyCountPatterns(runHistory) * 40;
                runColor = color;
                runY = 1;
            }
        }
        if (runColor)
            finderPenaltyAddHistory(runY, runHistory);
        finderPenaltyAddHistory(runColor ? size : runY + size, runHistory);
        score += finderPenaltyCountPatterns(runHistory) * 40;
    }

    // Rule 2: 2x2 blocks of same color
    for (let y = 0; y < size - 1; y++) {
        for (let x = 0; x < size - 1; x++) {
            const c = modules[y * size + x];
            if (c === modules[y * size + x + 1] &&
                c === modules[(y + 1) * size + x] &&
                c === modules[(y + 1) * size + x + 1])
                score += 3;
        }
    }

    // Rule 4: balance of dark and light modules
    let dark = 0;
    for (let i = 0; i < modules.length; i++)
        dark += modules[i];
    const total = size * size;
    const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    score += Math.max(0, k) * 10;

    return score;
}

export function canEncodeQr(text) {
    if (!text || typeof text !== 'string' || text.trim().length === 0)
        return false;
    return TEXT_ENCODER.encode(text).length <= MAX_QR_BYTES;
}

export function encodeQr(text) {
    if (!text || typeof text !== 'string')
        return null;
    const bytes = TEXT_ENCODER.encode(text);
    if (bytes.length === 0 || bytes.length > MAX_QR_BYTES)
        return null;

    let version = -1;
    for (let v = 1; v < ECC_M_TABLE.length; v++) {
        if (bytes.length <= getDataCapacityBytes(v)) {
            version = v;
            break;
        }
    }
    if (version === -1)
        return null;

    const size = version * 4 + 17;
    const modules = new Uint8Array(size * size);
    const isFunction = new Uint8Array(size * size);

    drawFunctionPatterns(modules, isFunction, size, version);
    const data = encodeDataCodewords(bytes, version);
    const allCodewords = addEccAndInterleave(data, version);
    drawCodewords(modules, isFunction, size, allCodewords);

    let bestMask = 0;
    let minPenalty = Infinity;
    for (let mask = 0; mask < 8; mask++) {
        applyMask(modules, isFunction, size, mask);
        drawFormatBits(modules, isFunction, size, mask);
        const penalty = computePenaltyScore(modules, size);
        if (penalty < minPenalty) {
            minPenalty = penalty;
            bestMask = mask;
        }
        applyMask(modules, isFunction, size, mask);
    }

    applyMask(modules, isFunction, size, bestMask);
    drawFormatBits(modules, isFunction, size, bestMask);

    return { size, version, modules };
}
