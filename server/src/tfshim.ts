import util from 'node:util';

// @tensorflow/tfjs-node still calls util helpers that Node deprecated (and later removed).
// Provide them up front; this module must be imported before tfjs-node loads.
const u = util as unknown as Record<string, unknown>;
u.isNullOrUndefined = (v: unknown) => v === null || v === undefined;
u.isArray = Array.isArray;
