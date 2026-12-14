'use strict';
// A weekly delivery of the general Markets report uses weekly comparisons.
// Delivery time, source cutoff and all other report preferences stay intact.
function scheduledReportEdition(report,schedule){
 return schedule.area==='markets' && schedule.reportKey==='overview' && schedule.delivery?.frequency==='weekly'
  ? {...report,analysisPeriod:'weekly'}
  : report;
}
module.exports={scheduledReportEdition};
