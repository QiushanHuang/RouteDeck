import json
import tempfile
import unittest
from pathlib import Path
from init_auth import create_record
from security import verify_password


class AuthSetupTests(unittest.TestCase):
    def test_setup_and_refusal_to_overwrite(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'auth.json'
            with self.assertRaises(ValueError):
                create_record(path, "fixture-string", "mismatch")
            self.assertFalse(path.exists())
            create_record(path, "fixture-string", "fixture-string")
            with self.assertRaises(FileExistsError):
                create_record(path, "second-fixture", "second-fixture")
            self.assertTrue(verify_password(json.loads(path.read_text()),"fixture-string"))
            self.assertNotIn("fixture-string",path.read_text())
            self.assertEqual(path.stat().st_mode & 0o777,0o600)
