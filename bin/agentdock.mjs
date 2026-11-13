#!/usr/bin/env node
// Runs the TypeScript connector directly, so the package needs no build step.
import { register } from "tsx/esm/api";

register();
await import("../src/connector/cli.ts");
