import { MAX_STACK, Op, readBytecode } from './vm-format.js';
function budget(value, min, max, label) {
    if (!Number.isSafeInteger(value) || value < min || value > max)
        throw new Error('Invalid VM ' + label + ' limit');
    return value;
}
function field(object, key, source) {
    const property = object !== null && typeof object === 'object' && Object.getOwnPropertyDescriptor(object, key);
    if (!property || !Object.hasOwn(property, 'value'))
        throw new Error('Missing own data field in ' + source + ': ' + key);
    return property.value;
}
function finite(value, source = 'arithmetic') {
    if (typeof value !== 'number' || !Number.isFinite(value))
        throw new Error('Expected finite number in ' + source);
    return value;
}
/** Configs are bound once. Omitting them permits a publisher to verify a binary
 * without a game's installed defaults, but such a VM cannot read missing configs. */
export function createBusinessVM(bytes, configs, limits = {}) {
    const code = readBytecode(bytes);
    const { maxSteps = 100_000, maxCommands = 4096 } = limits;
    const steps = budget(maxSteps, 1, 1_000_000, 'step');
    const commands = budget(maxCommands, 0, 16_384, 'command');
    const values = new Float64Array(code.configs.length);
    const unbound = configs === undefined && values.length > 0;
    if (!unbound) {
        for (let i = 0; i < values.length; i++) {
            const [id, path] = code.configs[i];
            let value = field(configs, id, 'config');
            for (const key of path.split('.'))
                value = field(value, key, 'config ' + id);
            values[i] = finite(value, 'config ' + id + '.' + path);
        }
    }
    const input = new Float64Array(code.inputs.length);
    const locals = new Float64Array(code.locals);
    const stack = new Float64Array(MAX_STACK);
    const batch = new Float64Array(code.ops.includes(Op.Emit) ? commands * 5 : 0);
    let state = new Float64Array(code.states);
    let draft = new Float64Array(code.states);
    return {
        frame(snapshot) {
            if (unbound)
                throw new Error('Missing VM configs');
            for (let i = 0; i < input.length; i++) {
                input[i] = finite(field(snapshot, code.inputs[i], 'input'), 'input');
            }
            // All host reads precede execution. Only numeric buffers enter the loop.
            draft.set(state);
            locals.fill(0);
            let pc = 0;
            let top = 0;
            let used = 0;
            for (let remaining = steps; remaining > 0; remaining--) {
                const arg = code.args[pc];
                switch (code.ops[pc++]) {
                    case Op.Literal:
                        stack[top++] = code.literals[arg];
                        break;
                    case Op.Input:
                        stack[top++] = input[arg];
                        break;
                    case Op.Config:
                        stack[top++] = values[arg];
                        break;
                    case Op.Local:
                        stack[top++] = locals[arg];
                        break;
                    case Op.State:
                        stack[top++] = draft[arg];
                        break;
                    case Op.Store:
                        locals[arg] = stack[--top];
                        break;
                    case Op.SetState:
                        draft[arg] = stack[--top];
                        break;
                    case Op.Dup:
                        stack[top] = stack[top - 1];
                        top++;
                        break;
                    case Op.Drop:
                        top--;
                        break;
                    case Op.Neg:
                        stack[top - 1] = -stack[top - 1];
                        break;
                    case Op.Not:
                        stack[top - 1] = +!stack[top - 1];
                        break;
                    case Op.Abs:
                        stack[top - 1] = Math.abs(stack[top - 1]);
                        break;
                    case Op.Floor:
                        stack[top - 1] = Math.floor(stack[top - 1]);
                        break;
                    case Op.Ceil:
                        stack[top - 1] = Math.ceil(stack[top - 1]);
                        break;
                    case Op.Round:
                        stack[top - 1] = Math.round(stack[top - 1]);
                        break;
                    case Op.Trunc:
                        stack[top - 1] = Math.trunc(stack[top - 1]);
                        break;
                    case Op.Sqrt:
                        stack[top - 1] = finite(Math.sqrt(stack[top - 1]));
                        break;
                    case Op.Add:
                        top--;
                        stack[top - 1] = finite(stack[top - 1] + stack[top]);
                        break;
                    case Op.Sub:
                        top--;
                        stack[top - 1] = finite(stack[top - 1] - stack[top]);
                        break;
                    case Op.Mul:
                        top--;
                        stack[top - 1] = finite(stack[top - 1] * stack[top]);
                        break;
                    case Op.Div:
                        top--;
                        stack[top - 1] = finite(stack[top - 1] / stack[top]);
                        break;
                    case Op.Mod:
                        top--;
                        stack[top - 1] = finite(stack[top - 1] % stack[top]);
                        break;
                    case Op.Eq:
                        top--;
                        stack[top - 1] = +(stack[top - 1] === stack[top]);
                        break;
                    case Op.Ne:
                        top--;
                        stack[top - 1] = +(stack[top - 1] !== stack[top]);
                        break;
                    case Op.Lt:
                        top--;
                        stack[top - 1] = +(stack[top - 1] < stack[top]);
                        break;
                    case Op.Le:
                        top--;
                        stack[top - 1] = +(stack[top - 1] <= stack[top]);
                        break;
                    case Op.Gt:
                        top--;
                        stack[top - 1] = +(stack[top - 1] > stack[top]);
                        break;
                    case Op.Ge:
                        top--;
                        stack[top - 1] = +(stack[top - 1] >= stack[top]);
                        break;
                    case Op.Min:
                        top--;
                        stack[top - 1] = Math.min(stack[top - 1], stack[top]);
                        break;
                    case Op.Max:
                        top--;
                        stack[top - 1] = Math.max(stack[top - 1], stack[top]);
                        break;
                    case Op.Jump:
                        pc = arg;
                        break;
                    case Op.JumpZero:
                        if (stack[--top] === 0)
                            pc = arg;
                        break;
                    case Op.JumpNonzero:
                        if (stack[--top] !== 0)
                            pc = arg;
                        break;
                    case Op.Emit:
                        if (used >= batch.length)
                            throw new Error('VM command limit exceeded');
                        top -= 5;
                        for (let i = 0; i < 5; i++)
                            batch[used++] = stack[top + i];
                        break;
                    case Op.Return: {
                        // Copy only the live command prefix. Never expose scratch storage or
                        // advance state if arithmetic, execution budgets or output allocation fail.
                        const frame = { result: stack[0], commands: batch.slice(0, used) };
                        const old = state;
                        state = draft;
                        draft = old;
                        return frame;
                    }
                    default: throw new Error('Unknown bytecode instruction');
                }
            }
            throw new Error('VM step limit exceeded');
        },
    };
}
