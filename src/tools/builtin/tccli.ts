// Launcher of the official Tencent Cloud command line: it is a Python package whose parts are already unpacked, and
// putting them in PYTHONPATH is enough to run it.
import { delimiter, join } from 'node:path';
import { tr } from '../../lang/index.ts';
import { become, having, rootsWith } from './exec.ts';

const PARTS = ['tccli', 'tencentcloud', 'six.py', 'jmespath', 'requests', 'urllib3', 'certifi', 'idna'];

// The first entry is the current directory with the files passed along, which must not be loaded as modules.
// The only plugins are object storage and login: the former needs more packages with binaries, the latter changes
// identity, so neither is loaded.
const START = `import sys
if sys.path[0] == '': sys.path.pop(0)
import os, certifi
if 'TH_ROOTS' in os.environ: certifi.where = lambda: os.environ['TH_ROOTS']
from tccli import plugin
plugin.import_plugins = dict
from tccli.main import main
sys.argv[0] = 'tccli'
sys.exit(main())`;

const roots = rootsWith(join(having('certifi')[0] ?? '', 'certifi/cacert.pem'));

become(
  'python3',
  ['-c', START, ...process.argv.slice(2)],
  {
    PYTHONPATH: [...PARTS, 'charset_normalizer'].flatMap(having).join(delimiter),
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONWARNINGS: 'ignore',
    ...(roots ? { TH_ROOTS: roots } : {}),
  },
  tr`python3 is not installed on the machine running the service; install Python 3.10 or later`,
);
