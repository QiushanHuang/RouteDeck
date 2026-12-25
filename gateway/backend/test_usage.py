import unittest
from usage import from_header,from_nodes,merge_usage

class UsageTests(unittest.TestCase):
    def test_standard_header_calculates_remaining(self):
        data=from_header('upload=100; download=200; total=1000; expire=1893456000')
        self.assertEqual(data['remainingBytes'],700)
        self.assertEqual(data['usedBytes'],300)
        self.assertEqual(data['expiresAt'],1893456000)

    def test_airport_metadata_labels_preserve_reset_precision(self):
        data=from_nodes([{'name':'剩余流量：125.50 GB'},{'name':'距离下次重置剩余：24 天'},
                         {'name':'套餐到期：2030-08-23'},{'name':'Example node'}],1234)
        self.assertEqual(data['remainingBytes'],125.5*1024**3)
        self.assertEqual(data['resetDays'],24)
        self.assertEqual(data['observedAt'],1234)
        self.assertEqual(data['expiresDate'],'2030-08-23')
        self.assertNotIn('totalBytes',data)
        self.assertNotIn('resetAt',data)

    def test_missing_or_malformed_data_is_not_invented(self):
        self.assertEqual(from_header('upload=nan; total=-1; expire=bad'),{})
        data=from_nodes([{'name':'套餐到期：not-a-date'},{'name':'剩余流量：未知'}],1234)
        self.assertEqual(data,{})
        self.assertNotIn('resetDays',from_header('expire=1893456000'))

    def test_native_totals_override_labels_without_losing_reset(self):
        data=merge_usage({'Upload':100,'Download':200,'Total':1000,'Expire':1893456000},
                         {'remainingBytes':999,'resetDays':20,'observedAt':1234})
        self.assertEqual(data['remainingBytes'],700)
        self.assertEqual(data['resetDays'],20)
