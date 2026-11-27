#!/usr/bin/env node
// The done-checker CLI. Node 22.18 or later runs the TypeScript source directly.
import { main } from '../src/cli.ts';

process.exitCode = await main(process.argv.slice(2));
