import { MemoryAdapter } from '../../src/adapters/memory';
import { storageContract } from './storage-contract';

storageContract('MemoryAdapter', async () => new MemoryAdapter());
