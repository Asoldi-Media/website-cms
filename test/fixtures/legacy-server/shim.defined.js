import { startSite } from '@damianhch/client-cms/site';
import { dirname } from 'path'; import { fileURLToPath } from 'url';
startSite({ root: dirname(fileURLToPath(import.meta.url)), legacyPrecedence: 'defined' });
