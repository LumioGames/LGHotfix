import ts from 'typescript';
import { utf8Bytes } from '../crypto-utils.js';
import { MAX_BYTECODE_BYTES } from '../hotfix/protocol.js';
import {
  checkField, HEADER_BYTES, MAGIC, MAX_INSTRUCTIONS, MAX_NAME_BYTES, MAX_SLOTS, Op, readBytecode, VERSION,
} from '../hotfix/vm-format.js';

const K = ts.SyntaxKind;
const binary = new Map([
  [K.PlusToken, Op.Add], [K.MinusToken, Op.Sub], [K.AsteriskToken, Op.Mul],
  [K.SlashToken, Op.Div], [K.PercentToken, Op.Mod],
  [K.EqualsEqualsEqualsToken, Op.Eq], [K.ExclamationEqualsEqualsToken, Op.Ne],
  [K.LessThanToken, Op.Lt], [K.LessThanEqualsToken, Op.Le],
  [K.GreaterThanToken, Op.Gt], [K.GreaterThanEqualsToken, Op.Ge],
]);
const compound = new Map([
  [K.PlusEqualsToken, Op.Add], [K.MinusEqualsToken, Op.Sub], [K.AsteriskEqualsToken, Op.Mul],
  [K.SlashEqualsToken, Op.Div], [K.PercentEqualsToken, Op.Mod],
]);
const math = new Map([
  ['min', Op.Min], ['max', Op.Max], ['abs', Op.Abs], ['floor', Op.Floor], ['ceil', Op.Ceil],
  ['round', Op.Round], ['trunc', Op.Trunc], ['sqrt', Op.Sqrt],
]);
const builtins = new Set(['Math', 'input', 'config', 'state', 'setState', 'emit']);

function serialize({ locals, literals, inputs, states, configs, words }) {
  const names = [...inputs.keys(), ...states.keys(), ...[...configs.keys()].flatMap(pair => pair.split('\0'))];
  const encoded = names.map(utf8Bytes);
  const size = HEADER_BYTES + literals.size * 8 + encoded.reduce((n, bytes) => n + 2 + bytes.length, 0) + words.length * 3;
  if (size > MAX_BYTECODE_BYTES) throw new Error('Bytecode size limit exceeded');
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC, true);
  let pos = 4;
  function u16(n) {
    view.setUint16(pos, n, true);
    pos += 2;
  }
  [VERSION, locals, literals.size, inputs.size, states.size, configs.size, words.length].forEach(u16);
  for (const number of literals.keys()) {
    view.setFloat64(pos, number, true);
    pos += 8;
  }
  for (const key of encoded) {
    u16(key.length);
    bytes.set(key, pos);
    pos += key.length;
  }
  for (const { op, arg } of words) {
    bytes[pos++] = op;
    u16(arg);
  }
  readBytecode(bytes); // Use the same structural and stack verifier as the device.
  return bytes;
}

function fail(file, position, reason) {
  const { line, character } = file.getLineAndCharacterOfPosition(position);
  throw new SyntaxError('frame.ts:' + (line + 1) + ':' + (character + 1) + ' ' + reason);
}

/** Parse exactly one virtual source file. No module resolution, type loading or JS generation. */
export function compileBusiness(source) {
  if (typeof source !== 'string' || source.length > 1024 * 1024) throw new Error('frame.ts:1:1 Invalid source size or type');
  try {
    const file = ts.createSourceFile('frame.ts', source, ts.ScriptTarget.ES2022, false, ts.ScriptKind.TS);
    const diagnostic = file.parseDiagnostics[0];
    if (diagnostic) fail(file, diagnostic.start, ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
    return compile(file);
  } catch (error) {
    if (error instanceof RangeError) throw new Error('frame.ts:1:1 Source nesting depth exceeded');
    throw error;
  }
}

function compile(file) {
  const code = { locals: 0, literals: new Map(), inputs: new Map(), states: new Map(), configs: new Map(), words: [] };
  const functions = new Map();
  const active = new Set();
  const used = new Set();
  let expansions = 0;
  let visits = 0;
  let current = file;

  function reject(node, reason) {
    fail(file, node.getStart(file), reason);
  }
  function visit(node) {
    // Inlining can revisit empty blocks or parentheses without emitting a word.
    if (++visits > 4 * MAX_INSTRUCTIONS) reject(node, 'Source complexity limit exceeded');
    current = node;
  }
  function type(node) {
    if (node.type && node.type.kind !== K.NumberKeyword) reject(node.type, 'Only number annotations are supported');
  }
  function emit(op, arg = 0) {
    if (code.words.length >= MAX_INSTRUCTIONS) reject(current, 'Instruction limit exceeded');
    const word = { op, arg };
    code.words.push(word);
    return word;
  }
  function patch(word) {
    word.arg = code.words.length;
  }
  function slot(pool, key) {
    if (!pool.has(key)) {
      if (pool !== code.literals && pool.size >= MAX_SLOTS) reject(current, 'Field slot limit exceeded');
      pool.set(key, pool.size);
    }
    return pool.get(key);
  }
  function literal(number) {
    if (!Number.isFinite(number)) reject(current, 'Expected a finite literal');
    emit(Op.Literal, slot(code.literals, number));
  }
  function key(node, kind) {
    if (!ts.isStringLiteral(node)) reject(node, 'Expected literal ' + kind + ' name');
    try {
      checkField(node.text, kind);
      if (utf8Bytes(node.text).length > MAX_NAME_BYTES) throw new Error('Name length limit exceeded');
    } catch (error) {
      reject(node, error.message);
    }
    return node.text;
  }
  function bind(ctx, name, mutable) {
    if (!ts.isIdentifier(name) || ctx.bindings.has(name.text) || functions.has(name.text) || builtins.has(name.text)) {
      reject(name, 'Expected a new local identifier');
    }
    if (code.locals >= MAX_SLOTS) reject(name, 'Local slot limit exceeded');
    const index = code.locals++;
    ctx.bindings.set(name.text, { index, mutable });
    emit(Op.Store, index);
  }
  function local(ctx, node, write = false) {
    const binding = ts.isIdentifier(node) && ctx.bindings.get(node.text);
    if (!binding || (write && !binding.mutable)) reject(node, write ? 'Expected mutable local' : 'Unknown local');
    return binding.index;
  }

  // Arguments evaluate left to right in the caller. The body gets fresh slots and
  // no caller bindings. Its returns jump to a single continuation with one value.
  function inline(ctx, fn, args) {
    if (active.has(fn)) reject(fn, 'Recursive calls are forbidden');
    if (active.size >= 16) reject(fn, 'Helper depth limit exceeded');
    if (++expansions > 1024) reject(fn, 'Helper expansion limit exceeded');
    const scope = { bindings: new Map(), returns: [], typed: !!fn.type };
    for (let i = 0; i < args.length; i++) {
      expression(ctx, args[i]);
      bind(scope, fn.parameters[i].name, true);
    }
    active.add(fn);
    used.add(fn);
    if (statement(scope, fn.body)) {
      if (scope.typed) reject(fn, 'Expected a numeric return on every path');
      literal(0);
    }
    scope.returns.forEach(patch);
    active.delete(fn);
  }

  function call(ctx, node, effect) {
    const target = node.expression;
    const args = node.arguments;
    if (node.questionDotToken || node.typeArguments) reject(node, 'Expected a direct call');
    function arity(n) {
      if (args.length !== n) reject(node, 'Expected ' + n + ' arguments');
    }
    if (!effect && ts.isPropertyAccessExpression(target) && !target.questionDotToken &&
        ts.isIdentifier(target.expression) && target.expression.text === 'Math' && math.has(target.name.text)) {
      const op = math.get(target.name.text);
      arity(op === Op.Min || op === Op.Max ? 2 : 1);
      for (const arg of args) expression(ctx, arg);
      emit(op);
      return;
    }
    if (!ts.isIdentifier(target)) reject(node, 'Unsupported call target');
    const name = target.text;
    if (functions.has(name) && name !== 'frame') {
      const fn = functions.get(name);
      arity(fn.parameters.length);
      inline(ctx, fn, args);
      if (effect) emit(Op.Drop);
    } else if (effect && name === 'emit') {
      arity(5);
      for (const arg of args) expression(ctx, arg);
      emit(Op.Emit);
    } else if (effect && name === 'setState') {
      arity(2);
      const index = slot(code.states, key(args[0], 'state'));
      expression(ctx, args[1]);
      emit(Op.SetState, index);
    } else if (!effect && (name === 'input' || name === 'state')) {
      arity(1);
      const pool = name === 'input' ? code.inputs : code.states;
      emit(name === 'input' ? Op.Input : Op.State, slot(pool, key(args[0], name)));
    } else if (!effect && name === 'config') {
      arity(2);
      emit(Op.Config, slot(code.configs, key(args[0], 'config') + '\0' + key(args[1], 'path')));
    } else reject(node, 'Unknown call or invalid return value');
  }

  function expression(ctx, node) {
    visit(node);
    if (ts.isParenthesizedExpression(node)) return expression(ctx, node.expression);
    if (ts.isNumericLiteral(node)) return literal(Number(node.text));
    if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return literal(+(node.kind === K.TrueKeyword));
    if (ts.isIdentifier(node)) {
      emit(Op.Local, local(ctx, node));
    } else if (ts.isCallExpression(node)) {
      call(ctx, node, false);
    } else if (ts.isPrefixUnaryExpression(node)) {
      expression(ctx, node.operand);
      if (node.operator === K.MinusToken) emit(Op.Neg);
      else if (node.operator === K.ExclamationToken) emit(Op.Not);
      else if (node.operator !== K.PlusToken) reject(node, 'Unsupported unary operator');
    } else if (ts.isConditionalExpression(node)) {
      expression(ctx, node.condition);
      const alternate = emit(Op.JumpZero);
      expression(ctx, node.whenTrue);
      const end = emit(Op.Jump);
      patch(alternate);
      expression(ctx, node.whenFalse);
      patch(end);
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      expression(ctx, node.left);
      if (operator === K.AmpersandAmpersandToken || operator === K.BarBarToken) {
        emit(Op.Dup);
        const end = emit(operator === K.AmpersandAmpersandToken ? Op.JumpZero : Op.JumpNonzero);
        emit(Op.Drop);
        expression(ctx, node.right);
        patch(end);
      } else {
        if (!binary.has(operator)) reject(node.operatorToken, 'Unsupported binary operator');
        expression(ctx, node.right);
        emit(binary.get(operator));
      }
    } else reject(node, 'Expected a numeric expression');
  }

  function declarations(ctx, list) {
    const flags = list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using);
    if (flags !== ts.NodeFlags.Let && flags !== ts.NodeFlags.Const) reject(list, 'Expected let or const');
    for (const decl of list.declarations) {
      type(decl);
      if (!decl.initializer || decl.exclamationToken) reject(decl, 'Expected a local initializer');
      expression(ctx, decl.initializer);
      bind(ctx, decl.name, flags === ts.NodeFlags.Let);
    }
  }

  function effect(ctx, node) {
    visit(node);
    if (ts.isCallExpression(node)) {
      call(ctx, node, true);
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      const index = local(ctx, node.left, true);
      if (compound.has(operator)) emit(Op.Local, index);
      else if (operator !== K.EqualsToken) reject(node, 'Expected assignment');
      expression(ctx, node.right);
      if (compound.has(operator)) emit(compound.get(operator));
      emit(Op.Store, index);
    } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
               (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
      const index = local(ctx, node.operand, true);
      emit(Op.Local, index);
      literal(1);
      emit(node.operator === K.PlusPlusToken ? Op.Add : Op.Sub);
      emit(Op.Store, index);
    } else reject(node, 'Unsupported statement expression');
  }

  function loop(ctx, node) {
    const scope = { ...ctx, bindings: new Map(ctx.bindings), loop: { breaks: [], continues: [] } };
    const isFor = ts.isForStatement(node);
    if (isFor && node.initializer) {
      if (ts.isVariableDeclarationList(node.initializer)) declarations(scope, node.initializer);
      else effect(scope, node.initializer);
    }
    const start = code.words.length;
    const condition = isFor ? node.condition : node.expression;
    if (condition) expression(scope, condition);
    else literal(1);
    const done = emit(Op.JumpZero);
    const fallsThrough = statement(scope, node.statement);
    scope.loop.continues.forEach(patch);
    if (fallsThrough || scope.loop.continues.length) {
      if (isFor && node.incrementor) effect(scope, node.incrementor);
      emit(Op.Jump, start);
    } else if (isFor && node.incrementor) reject(node.incrementor, 'Unreachable increment');
    patch(done);
    scope.loop.breaks.forEach(patch);
  }

  // The return value tells the caller whether control can reach the next statement.
  function statement(ctx, node) {
    visit(node);
    if (ts.isBlock(node)) {
      const scope = { ...ctx, bindings: new Map(ctx.bindings) };
      let fallsThrough = true;
      for (const item of node.statements) {
        if (!fallsThrough) reject(item, 'Unreachable statement');
        if (ts.isVariableStatement(item) && !item.modifiers) declarations(scope, item.declarationList);
        else fallsThrough = statement(scope, item);
      }
      return fallsThrough;
    }
    if (ts.isExpressionStatement(node)) {
      effect(ctx, node.expression);
    } else if (ts.isIfStatement(node)) {
      expression(ctx, node.expression);
      const alternate = emit(Op.JumpZero);
      const next = statement(ctx, node.thenStatement);
      const end = next && node.elseStatement && emit(Op.Jump);
      patch(alternate);
      if (node.elseStatement) {
        const other = statement(ctx, node.elseStatement);
        if (end) patch(end);
        return next || other;
      }
    } else if (ts.isForStatement(node) || ts.isWhileStatement(node)) {
      loop(ctx, node);
    } else if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      if (node.label || !ctx.loop) reject(node, 'Expected an unlabeled loop control statement');
      const jumps = ts.isBreakStatement(node) ? ctx.loop.breaks : ctx.loop.continues;
      jumps.push(emit(Op.Jump));
      return false;
    } else if (ts.isReturnStatement(node)) {
      if (node.expression) expression(ctx, node.expression);
      else if (ctx.typed) reject(node, 'Expected a numeric result');
      else literal(0);
      if (ctx.returns) ctx.returns.push(emit(Op.Jump));
      else emit(Op.Return);
      return false;
    } else if (!ts.isEmptyStatement(node)) reject(node, 'Unsupported statement');
    return true;
  }

  for (const fn of file.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.body || !fn.name || fn.asteriskToken || fn.typeParameters ||
        functions.has(fn.name.text) || builtins.has(fn.name.text)) reject(fn, 'Expected a named, synchronous function');
    type(fn);
    if (fn.name.text === 'frame') {
      if (fn.modifiers?.length !== 1 || fn.modifiers[0].kind !== K.ExportKeyword || fn.parameters.length) {
        reject(fn, 'Expected export function frame()');
      }
    } else if (fn.modifiers) reject(fn, 'Helpers cannot have modifiers');
    for (const param of fn.parameters) {
      type(param);
      if (param.initializer || param.dotDotDotToken || param.questionToken || param.modifiers ||
          !ts.isIdentifier(param.name) || param.name.text === 'this') reject(param, 'Expected a numeric parameter');
    }
    functions.set(fn.name.text, fn);
  }
  const entry = functions.get('frame');
  if (!entry) reject(file, 'Missing export function frame()');
  if (statement({ bindings: new Map(), typed: !!entry.type }, entry.body)) {
    if (entry.type) reject(entry, 'Expected a numeric return on every path');
    literal(0);
    emit(Op.Return);
  }
  for (const fn of functions.values()) {
    if (fn !== entry && !used.has(fn)) reject(fn, 'Unused helper');
  }
  try {
    return serialize(code);
  } catch (error) {
    reject(current, error.message);
  }
}
