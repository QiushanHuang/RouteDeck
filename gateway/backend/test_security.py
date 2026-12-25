import unittest
from security import password_record, verify_password, valid_origin, Sessions, LoginLimiter

class SecurityTests(unittest.TestCase):
    def test_password_is_salted_and_wrong_password_is_rejected(self):
        one=password_record('test-only-password')
        two=password_record('test-only-password')
        self.assertNotIn('test-only-password',str(one))
        self.assertNotEqual(one,two)
        self.assertTrue(verify_password(one,'test-only-password'))
        self.assertFalse(verify_password(one,'wrong-password'))
        self.assertFalse(verify_password({},'test-only-password'))

    def test_origin_must_be_exact_local_origin(self):
        allowed={'http://192.0.2.2:8080'}
        self.assertTrue(valid_origin('http://192.0.2.2:8080',allowed))
        for origin in [None,'null','https://evil.test','http://192.0.2.2:8080.evil.test','http://192.0.2.2:8080/path']:
            with self.subTest(origin=origin): self.assertFalse(valid_origin(origin,allowed))

    def test_expired_and_revoked_sessions_are_rejected(self):
        now=[100]
        sessions=Sessions(ttl=10,clock=lambda:now[0])
        token,csrf=sessions.create()
        self.assertNotEqual(token,csrf)
        self.assertEqual(sessions.get(token)['csrf'],csrf)
        now[0]=111
        self.assertIsNone(sessions.get(token))
        token,_=sessions.create()
        sessions.remove(token)
        self.assertIsNone(sessions.get(token))

    def test_failed_logins_are_rate_limited_per_client(self):
        now=[100]
        limiter=LoginLimiter(clock=lambda:now[0])
        for _ in range(6): limiter.failure('client-a')
        self.assertFalse(limiter.allowed('client-a'))
        self.assertTrue(limiter.allowed('client-b'))
        now[0]+=61
        self.assertTrue(limiter.allowed('client-a'))

if __name__=='__main__': unittest.main()
