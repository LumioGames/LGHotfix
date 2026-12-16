import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileBusiness } from '../packaging/src/publish/compile.js';
import { createBusinessVM } from '../packaging/src/hotfix/vm.js';

const compile = body => compileBusiness('export function frame() { ' + body + ' }');
const run = (body, limits) => createBusinessVM(compile(body), {}, limits);

test('two independently compiled games change scoring and UI on identical inputs and config', () => {
  const source = `
    function price(taps: number, unit: number): number {
      if (taps >= 3) return unit * 2;
      return unit;
    }
    export function frame(): number {
      const count = input("taps");
      let score: number = state("score");
      const unit = config("config/tuning", "shop.items.0.price");
      for (let i = 0; i < count; i++) {
        score += price(count, unit);
        emit(1, i * 20, 40, score, 1);
      }
      if (input("event") && score >= 10) {
        score += 3;
        emit(2, score, 25, 80, 0);
      }
      setState("score", score);
      return state("score");
    }`;
  const bytes = compileBusiness(source);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual(bytes, compileBusiness(source));
  assert.equal(Buffer.from(bytes).includes('function frame'), false);
  const config = { 'config/tuning': { shop: { items: [{ price: 2 }] } } };
  const fixed = createBusinessVM(bytes, config);
  const original = createBusinessVM(compileBusiness(source.replace('unit * 2', 'unit + 1')), config);
  config['config/tuning'].shop.items[0].price = 99;
  bytes.fill(255);
  const input = { taps: 3, event: 1 };
  assert.equal(original.frame(input).result, 9);
  const first = fixed.frame(input);
  assert.equal(first.result, 15);
  const second = fixed.frame({ taps: 1, event: 0 });
  assert.equal(second.result, 17);
  assert.deepEqual(first.commands, Float64Array.of(1, 0, 40, 4, 1, 1, 20, 40, 8, 1, 1, 40, 40, 12, 1, 2, 15, 25, 80, 0));
  assert.deepEqual(second.commands, Float64Array.of(1, 0, 40, 17, 1));
  assert.equal(second.commands.buffer.byteLength, 5 * Float64Array.BYTES_PER_ELEMENT);
  first.commands.fill(-1);
  assert.deepEqual(fixed.frame({ taps: 0, event: 0 }), { result: 17, commands: new Float64Array() });
});

test('loops, block locals, continue, break and nested early returns use lexical bindings', () => {
  const vm = run(`
    let i = 0, total = 0;
    while (i < 8) {
      ++i;
      if (i % 2 === 0) continue;
      if (i > 5) break;
      for (let j = 3; j > 0; --j) {
        if (j === 2) continue;
        if (j === 1) break;
        total += i * j;
      }
    }
    if (total !== 27) return -1;
    else if (input("sign") <= 0) return -total;
    else return +total;
  `);
  assert.equal(vm.frame({ sign: -2 }).result, -27);
  assert.equal(vm.frame({ sign: 2 }).result, 27);
  assert.equal(run('let x = 5; x *= 4; x /= 2; x -= 1; x %= 5; x--; return x;').frame({}).result, 3);
  assert.equal(run('emit(3, 0, 0, 0, 0);').frame({}).result, 0);
});

test('short circuit returns the selected number, skips effects and joins with exactly one stack value', () => {
  const vm = createBusinessVM(compileBusiness(`
    function mark(n: number) { setState("calls", state("calls") + 1); return n; }
    function choose(n: number) { return n ? mark(n) : 1 / 0; }
    export function frame() {
      const x = (0 && mark(6)) + (5 || mark(7));
      const y = !false && (true ? choose(2) : 1 / 0);
      return x * 10 + y + state("calls");
    }
  `));
  assert.equal(vm.frame({}).result, 53);
  assert.equal(vm.frame({}).result, 54);
  assert.equal(run('return (0 || 3) * (1 && -2);').frame({}).result, -6);
});

test('pure math operates on finite numbers inside the interpreter', () => {
  assert.equal(run(`
    const x = Math.min(Math.max(-3, Math.abs(-5)), 8);
    return x + Math.trunc(-1.9) + Math.floor(-1.2) + Math.ceil(1.2) + Math.round(2.5) + Math.sqrt(9);
  `).frame({}).result, 10);
  for (const expr of ['1 / 0', '0 / 0', '3 % 0', '1e308 * 2', 'Math.sqrt(-1)']) {
    assert.throws(() => run('let x = ' + expr + '; return 0;').frame({}), /finite/i);
  }
});

test('a failed frame commits neither state nor commands and cannot contaminate the next frame', () => {
  const vm = run(`
    setState("wins", state("wins") + 1);
    emit(1, state("wins"), 0, 0, 0);
    if (input("bad") === 1) return 1 / 0;
    if (input("bad") === 2) while (true) {}
    if (input("bad") === 3) emit(9, 1, 2, 3, 4);
    return state("wins");
  `, { maxSteps: 80, maxCommands: 1 });
  const first = vm.frame({ bad: 0 });
  for (const [bad, reason] of [[1, /finite/i], [2, /step/i], [3, /command/i]]) {
    assert.throws(() => vm.frame({ bad }), reason);
  }
  assert.deepEqual(vm.frame({ bad: 0 }), { result: 2, commands: Float64Array.of(1, 2, 0, 0, 0) });
  assert.deepEqual(first, { result: 1, commands: Float64Array.of(1, 1, 0, 0, 0) });
});

test('each instruction consumes a step, zero commands disables output and limits have hard caps', () => {
  const bytes = compile('return 1;');
  assert.equal(createBusinessVM(bytes, {}, { maxSteps: 2, maxCommands: 0 }).frame({}).result, 1);
  assert.throws(() => createBusinessVM(bytes, {}, { maxSteps: 1 }).frame({}), /step/i);
  assert.throws(() => run('emit(1,2,3,4,5);', { maxCommands: 0 }).frame({}), /command/i);
  assert.throws(() => run('for (;;) {}').frame({}), /step/i);
  for (const value of [-1, 1.1, '1', NaN, Infinity, null, 1_000_001]) {
    assert.throws(() => createBusinessVM(bytes, {}, { maxSteps: value }), /step/i);
    assert.throws(() => createBusinessVM(bytes, {}, { maxCommands: value }), /command/i);
  }
  assert.throws(() => createBusinessVM(bytes, {}, { maxSteps: 0 }), /step/i);
  assert.throws(() => createBusinessVM(bytes, {}, { maxCommands: 16_385 }), /command/i);
});

test('input and config read only own data fields and reject accessors or nonnumeric values without coercion', () => {
  let called = false;
  function trap() { called = true; return 4; }
  const input = run('return input("x") + input("x");');
  const config = compile('return config("config/tuning", "stats.x");');
  const bind = stats => createBusinessVM(config, { 'config/tuning': { stats } });
  assert.throws(() => createBusinessVM(config).frame({}), /config/i);
  assert.throws(() => createBusinessVM(config, Object.create({ 'config/tuning': { stats: { x: 2 } } })), /config/i);
  for (const value of [null, {}, Object.create({ x: 1 }), { get x() { return trap(); } },
    ...[NaN, Infinity, -Infinity, false, '5', null, [], { valueOf: trap }].map(x => ({ x }))]) {
    assert.throws(() => input.frame(value), /input/i);
    assert.throws(() => bind(value), /config/i);
  }
  const good = Object.assign(Object.create(null), { x: 2 });
  Object.defineProperty(good, 'unused', { get: trap });
  assert.equal(input.frame(good).result, 4);
  assert.equal(bind(good).frame({}).result, 2);
  assert.equal(called, false);
});

test('source diagnostics reject invalid syntax, host access, unsupported declarations and mismatched values', () => {
  const invalid = [
    '', 'export function frame(n: number) { return n; }', 'export async function frame() {}',
    'export default function frame() {}', 'export function* frame() {}', 'export function frame<T>() {}',
    'function frame() {}', 'export function frame(): string { return 2; }',
    'export function frame() { return 1; } globalThis.sideEffect()',
    'import { x } from "game"; export function frame() { return x; }',
    'function f() { return f(); } export function frame() { return f(); }',
    'function f() { return g(); } function g() { return f(); } export function frame() { return f(); }',
    'function f() { return x; } export function frame() { let x=42; return f(); }',
    'function bad() { return globalThis; } export function frame() { return 0; }',
    ...[
      'let x = ;', 'return "1";', 'const x: string = 1;', 'let x;', 'var x=1;',
      'let x = 1; let x=2;', 'let a=a;', 'const a = 1; a++;', 'input = 1;', 'let input = 2;',
      '{ const k = 2; } return k;', 'return window;', 'return this;', 'return obj.key;',
      'return input("x").constructor;', 'return Math.random();', 'return Math["abs"](-2);',
      'return Math.abs(1, 2);', 'return Math?.floor(2);', 'return input?.("x");',
      'return require("net");', 'return eval("1");', 'return Function("return 1")();',
      'return import("fs");', 'return new Date();', 'return (() => 2)();', 'return [1][0];',
      'return config("x", "a.__proto__.b");', 'return config("../x", "b");',
      'return state("constructor");', 'return input("prototype");', 'return input("");',
      'return config("x", "a..b");', 'return state(0);', 'return input("x", 1);',
      'return emit(1,2,3,4,5);', 'emit(1,2);', 'setState("x");', 'return setState("x", 1);',
      'return input<number>("a");', 'return 1e999;', 'return 1n;', 'break;', 'continue;',
    ].map(body => 'export function frame() { ' + body + ' }'),
  ];
  for (const source of invalid) assert.throws(() => compileBusiness(source), /frame\.ts:\d+:\d+/, source);
});

test('code, locals, field names and helper expansion have publication limits', () => {
  const many = (n, statement) => Array.from({ length: n }, (_, index) => statement(index)).join('');
  assert.throws(() => compile(many(1025, i => 'let n' + i + '=0;')), /slot/i);
  assert.throws(() => compile(many(1025, i => 'setState("n' + i + '",0);')), /slot/i);
  assert.throws(() => compile('return input("' + '分'.repeat(200) + '");'), /name|key/i);
  assert.throws(() => compile('let i=0;' + 'i++;'.repeat(17_000)), /instruction/i);
  const helpers = many(30, i => 'function f' + i + '(){return f' + (i + 1) + '();}');
  assert.throws(() => compileBusiness(helpers + 'function f30(){return 1;} export function frame(){return f0();}'), /depth/i);
});

test('without TextEncoder and TextDecoder, names round-trip through UTF-8 and malformed bytes still fail', () => {
  const { TextEncoder, TextDecoder } = globalThis;
  try {
    globalThis.TextEncoder = undefined;
    globalThis.TextDecoder = undefined;
    const bytes = compile('setState("分🌐", input("分🌐")); return state("分🌐") + config("shop", "价");');
    assert.equal(createBusinessVM(bytes, { shop: { 价: 2 } }).frame({ '分🌐': 7 }).result, 9);
    const bad = bytes.slice();
    bad[bad.indexOf(0xf0)] = 0xff;
    assert.throws(() => createBusinessVM(bad), /UTF-8/i);
  } finally {
    Object.assign(globalThis, { TextEncoder, TextDecoder });
  }
});

// Independent LGBC/1 fixture. One f64 constant, then (u8 opcode, u16 operand) words.
function fixture(...words) {
  const bytes = Buffer.alloc(26 + 3 * words.length);
  bytes.write('LGBC');
  bytes.writeUInt16LE(1, 4);
  bytes.writeUInt16LE(1, 8);
  bytes.writeUInt16LE(words.length, 16);
  bytes.writeDoubleLE(12.5, 18);
  words.forEach(([op, arg = 0], index) => {
    bytes.writeUInt8(op, 26 + index * 3);
    bytes.writeUInt16LE(arg, 27 + index * 3);
  });
  return bytes;
}

test('the decoder bounds header, pools, lengths, finite literals, version and exact file consumption', () => {
  const good = fixture([1], [44]);
  assert.equal(createBusinessVM(good).frame({}).result, 12.5);
  const padded = Buffer.concat([Buffer.alloc(7), good, Buffer.alloc(3)]);
  assert.equal(createBusinessVM(padded.subarray(7, -3)).frame({}).result, 12.5);
  for (let i = 0; i < good.length; i++) assert.throws(() => createBusinessVM(good.subarray(0, i)));
  for (const bad of [null, {}, [], new Uint16Array(good), new Uint8Array(1_048_577), padded.subarray(7)]) {
    assert.throws(() => createBusinessVM(bad));
  }
  for (const offset of [0, 4, 6, 8, 10, 12, 14, 16]) {
    const bad = Buffer.from(good);
    bad.writeUInt16LE(65535, offset);
    assert.throws(() => createBusinessVM(bad));
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    const bad = Buffer.from(good);
    bad.writeDoubleLE(value, 18);
    assert.throws(() => createBusinessVM(bad), /finite/i);
  }
  for (const key of ['constructor', '__proto__', 'prototype', '\ufeffabc']) {
    const raw = Buffer.from(compile('return input("' + 'a'.repeat(Buffer.byteLength(key)) + '");'));
    raw.write(key, 20);
    assert.throws(() => createBusinessVM(raw));
  }
});

test('all instructions are checked before execution, including jump joins, unreachable code and stack bounds', () => {
  for (const words of [
    [], [[255]], [[1, 1], [44]], [[2], [44]], [[3], [44]], [[4], [44]], [[5], [44]],
    [[1], [6], [44]], [[1], [7], [44]], [[1], [44, 1]], [[40, 2], [44]], [[40, 0]],
    [[1], [41, 9], [1], [44]], [[1]], [[44]], [[1], [1], [44]], [[1], [20], [44]],
    [[1], [43], [44]], [[1], [44], [1], [44]], [[1], [41, 3], [1], [1], [44]],
    [[1], [40, 0]], [...Array(257).fill([1]), ...Array(256).fill([9]), [44]],
  ]) assert.throws(() => createBusinessVM(fixture(...words)), /bytecode|stack|jump|instruction|slot|operand/i);
});

test('helper arguments execute once from left to right and local assignments do not alias their caller', () => {
  const vm = createBusinessVM(compileBusiness(`
    function next() {
      setState("i", state("i") + 1);
      return state("i");
    }
    function combine(a: number, b: number): number {
      a = a * 100;
      return a + b;
    }
    export function frame() {
      const a = 7;
      let value = 0;
      value = combine(next(), next());
      return value + combine(a, a) + a;
    }
  `));
  assert.equal(vm.frame({}).result, 816);
  assert.equal(vm.frame({}).result, 1018);
});

test('the full stack and command capacity are usable and the first excess command fails', () => {
  const full = fixture(...Array(256).fill([1]), ...Array(255).fill([9]), [44]);
  assert.equal(createBusinessVM(full).frame({}).result, 12.5);
  const bytes = compile('for (let i = 0; i < input("n"); i++) emit(1, i, 2, 3, 4);');
  for (const [n, limits] of [[4096, undefined], [16_384, { maxSteps: 1_000_000, maxCommands: 16_384 }]]) {
    const vm = createBusinessVM(bytes, {}, limits);
    const { commands } = vm.frame({ n });
    assert.equal(commands.length, n * 5);
    assert.equal(commands.at(-4), n - 1);
    assert.throws(() => vm.frame({ n: n + 1 }), /command/i);
  }
});

test('compiler work is bounded even when inlined code emits no instructions for most source nodes', () => {
  const source = 'function f(){' + ';'.repeat(530) + '} export function frame(){' + 'f();'.repeat(512) + '}';
  assert.throws(() => compileBusiness(source), /complexity/i);
  assert.throws(() => compileBusiness(' '.repeat(1024 * 1024 + 1)), /size/i);
});
