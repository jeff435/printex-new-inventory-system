'use strict';
const { router } = require('../http');

const r = router();
require('./auth')(r);
require('./catalog')(r);
require('./products')(r);
require('./publicCatalogue')(r);
require('./inventory')(r);
require('./branches')(r);
require('./payroll')(r);
require('./proforma')(r);
require('./debts')(r);
require('./suppliers')(r);
require('./purchases')(r);
require('./expenses')(r);
require('./uploads')(r);
require('./analytics')(r);
require('./orders')(r);
require('./payments')(r);
require('./loyalty')(r);
require('./wallet')(r);
require('./favorites')(r);
require('./ratings')(r);
require('./deliveries')(r);
require('./adminAi')(r);
require('./chat')(r);

module.exports = r;
