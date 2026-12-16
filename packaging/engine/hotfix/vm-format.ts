import { checkId } from '../../src/protocol.js';
import { MAX_BYTECODE_BYTES } from './protocol.js';
import { decodeUtf8 } from './utf8.js';

// LGBC v1, little-endian. Magic, then seven u16 fields: version, locals, literals,
// inputs, states, configs and instructions. Pools contain f64 literals, UTF-8 names
// (u16 byte length) and pairs of config ID / field path. Each instruction is u8 + u16.
// Jumps address instruction indices, never byte offsets or data.
export const MAGIC = 0x4342474c;
export const VERSION = 1;
export const HEADER_BYTES = 18;
export const MAX_SLOTS = 1024;
export const MAX_NAME_BYTES = 512;
export const MAX_INSTRUCTIONS = 65535;
export const MAX_STACK = 256;

export enum Op {
  Literal = 1, Input, Config, Local, State, Store, SetState, Dup, Drop,
  Neg = 10, Not, Abs, Floor, Ceil, Round, Trunc, Sqrt,
  Add = 20, Sub, Mul, Div, Mod, Eq, Ne, Lt, Le, Gt, Ge, Min, Max,
  Jump = 40, JumpZero, JumpNonzero, Emit, Return,
}

export function checkField(name: string, kind: 'config' | 'path' | 'input' | 'state'): void {
  if (kind === 'config') checkId(name);
  const parts = kind === 'config' ? name.split('/') : name.split('.');
  if (parts.length > 32 || /[\x00-\x1f\x7f\ufeff]/.test(name) || parts.some(part =>
    !part || part === '__proto__' || part === 'prototype' || part === 'constructor')) {
    throw new Error('Invalid ' + kind + ' key');
  }
}

interface Program {
  locals: number;
  literals: Float64Array;
  inputs: string[];
  states: number;
  configs: [string, string][];
  ops: Uint8Array;
  args: Uint16Array;
}

// Every reachable instruction has exactly one entry stack height, even across
// backward edges. Each instruction is enqueued once, so validation is linear.
function verify(program: Program): void {
  const { locals, literals, inputs, states, configs, ops, args } = program;
  const depths = new Int16Array(ops.length).fill(-1);
  const queue: number[] = [];
  function visit(pc: number, depth: number) {
    if (pc >= ops.length) throw new Error('Invalid bytecode jump or fallthrough');
    if (depth > MAX_STACK) throw new Error('Bytecode stack limit exceeded');
    if (depths[pc] === -1) {
      depths[pc] = depth;
      queue.push(pc);
    } else if (depths[pc] !== depth) {
      throw new Error('Inconsistent bytecode stack depth');
    }
  }

  let hasReturn = false;
  visit(0, 0);
  for (let i = 0; i < queue.length; i++) {
    const pc = queue[i];
    const op = ops[pc];
    const arg = args[pc];
    const depth = depths[pc];
    let bound = 1; // No-argument instructions must encode zero.
    let take = 0;
    let give = 0;
    if (op >= Op.Literal && op <= Op.SetState) {
      switch (op) {
        case Op.Literal: bound = literals.length; break;
        case Op.Input: bound = inputs.length; break;
        case Op.Config: bound = configs.length; break;
        case Op.Local: case Op.Store: bound = locals; break;
        case Op.State: case Op.SetState: bound = states; break;
      }
      if (op === Op.Store || op === Op.SetState) take = 1;
      else give = 1;
    } else if (op >= Op.Neg && op <= Op.Sqrt) {
      take = 1;
      give = 1;
    } else if (op >= Op.Add && op <= Op.Max) {
      take = 2;
      give = 1;
    } else {
      switch (op) {
        case Op.Dup: take = 1; give = 2; break;
        case Op.Drop: take = 1; break;
        case Op.Jump: case Op.JumpZero: case Op.JumpNonzero:
          bound = ops.length;
          if (op !== Op.Jump) take = 1;
          break;
        case Op.Emit: take = 5; break;
        case Op.Return: take = 1; break;
        default: throw new Error('Unknown bytecode instruction');
      }
    }
    if (arg >= bound) throw new Error('Invalid bytecode operand at instruction ' + pc);
    if (depth < take) throw new Error('Bytecode stack underflow');
    const next = depth - take + give;
    if (op === Op.Return) {
      if (next !== 0) throw new Error('Invalid bytecode return stack');
      hasReturn = true;
      continue;
    }
    if (op === Op.Jump || op === Op.JumpZero || op === Op.JumpNonzero) visit(arg, next);
    if (op !== Op.Jump) visit(pc + 1, next);
  }
  if (!hasReturn || queue.length !== ops.length) throw new Error('Missing return or unreachable bytecode');
}

export function readBytecode(bytes: Uint8Array): Program {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== '[object Uint8Array]' ||
      bytes.byteLength < HEADER_BYTES || bytes.byteLength > MAX_BYTECODE_BYTES) {
    throw new Error('Invalid bytecode size or type');
  }
  const snapshot = new Uint8Array(bytes);
  const view = new DataView(snapshot.buffer);
  if (view.getUint32(0, true) !== MAGIC || view.getUint16(4, true) !== VERSION) {
    throw new Error('Invalid bytecode magic or version');
  }
  const locals = view.getUint16(6, true);
  const literalCount = view.getUint16(8, true);
  const inputCount = view.getUint16(10, true);
  const states = view.getUint16(12, true);
  const configCount = view.getUint16(14, true);
  const count = view.getUint16(16, true);
  if (Math.max(locals, inputCount, states, configCount) > MAX_SLOTS) throw new Error('Bytecode slot limit exceeded');
  const codeStart = snapshot.length - count * 3;
  if (HEADER_BYTES + literalCount * 8 > codeStart) throw new Error('Truncated bytecode');
  let pos = HEADER_BYTES;
  const literals = new Float64Array(literalCount);
  for (let i = 0; i < literalCount; i++, pos += 8) {
    literals[i] = view.getFloat64(pos, true);
    if (!Number.isFinite(literals[i])) throw new Error('Expected finite bytecode literal');
  }

  function name(kind: Parameters<typeof checkField>[1]): string {
    if (pos + 2 > codeStart) throw new Error('Truncated bytecode name');
    const size = view.getUint16(pos, true);
    pos += 2;
    if (!size || size > MAX_NAME_BYTES || pos + size > codeStart) throw new Error('Invalid bytecode name length');
    const raw = snapshot.subarray(pos, pos + size);
    pos += size;
    // decodeUtf8 strips a leading BOM for JSON. It must never alias another key here.
    if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) throw new Error('Invalid bytecode name BOM');
    const key = decodeUtf8(raw);
    checkField(key, kind);
    return key;
  }

  const inputs = Array.from({ length: inputCount }, () => name('input'));
  const stateNames = Array.from({ length: states }, () => name('state'));
  const configs = Array.from({ length: configCount }, (): [string, string] => [name('config'), name('path')]);
  if (pos !== codeStart) throw new Error('Unexpected bytecode data');
  if (new Set(inputs).size !== inputCount || new Set(stateNames).size !== states ||
      new Set(configs.map(([id, path]) => id + '\0' + path)).size !== configCount) {
    throw new Error('Duplicate bytecode slot');
  }
  const ops = new Uint8Array(count);
  const args = new Uint16Array(count);
  for (let i = 0; i < count; i++, pos += 3) {
    ops[i] = snapshot[pos];
    args[i] = view.getUint16(pos + 1, true);
  }
  const program = { locals, literals, inputs, states, configs, ops, args };
  verify(program);
  return program;
}
