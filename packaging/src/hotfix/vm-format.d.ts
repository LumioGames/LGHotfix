export declare const MAGIC = 1128417100;
export declare const VERSION = 1;
export declare const HEADER_BYTES = 18;
export declare const MAX_SLOTS = 1024;
export declare const MAX_NAME_BYTES = 512;
export declare const MAX_INSTRUCTIONS = 65535;
export declare const MAX_STACK = 256;
export declare enum Op {
    Literal = 1,
    Input = 2,
    Config = 3,
    Local = 4,
    State = 5,
    Store = 6,
    SetState = 7,
    Dup = 8,
    Drop = 9,
    Neg = 10,
    Not = 11,
    Abs = 12,
    Floor = 13,
    Ceil = 14,
    Round = 15,
    Trunc = 16,
    Sqrt = 17,
    Add = 20,
    Sub = 21,
    Mul = 22,
    Div = 23,
    Mod = 24,
    Eq = 25,
    Ne = 26,
    Lt = 27,
    Le = 28,
    Gt = 29,
    Ge = 30,
    Min = 31,
    Max = 32,
    Jump = 40,
    JumpZero = 41,
    JumpNonzero = 42,
    Emit = 43,
    Return = 44
}
export declare function checkField(name: string, kind: 'config' | 'path' | 'input' | 'state'): void;
interface Program {
    locals: number;
    literals: Float64Array;
    inputs: string[];
    states: number;
    configs: [string, string][];
    ops: Uint8Array;
    args: Uint16Array;
}
export declare function readBytecode(bytes: Uint8Array): Program;
export {};
