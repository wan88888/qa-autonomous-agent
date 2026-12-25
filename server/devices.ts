import { z } from 'zod';
import type { DeviceInfo } from '../src/shared/types.js';
const simulators=z.object({devices:z.record(z.string(),z.array(z.object({udid:z.string().uuid(),name:z.string(),state:z.string(),isAvailable:z.boolean().optional()})))});
export function parseIosDevices(output:string):DeviceInfo[]{
  return Object.values(simulators.parse(JSON.parse(output)).devices).flat().filter(d=>d.isAvailable!==false).map(d=>({id:d.udid,name:d.name,platform:'ios',state:d.state}));
}
