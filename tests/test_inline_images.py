"""L6b（12-05 晚）：正文表格内 <img src="figures/…"> 引用的图必须在磁盘上；文件名带空格也要整串核对。
回归：12-05 清理格内灯图时，脚本按「遇空格截断」的正则把一张仍被引用、文件名带空格的灯图当孤儿移走，
check_src 的 L6（只查 %%FIG%%）与 S10（比 git 索引、正则遇空格截断）都没拦住，直到门禁出 Word 才炸。只用合成数据。"""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('check_src', ROOT / 'tools/check_src.py')
check_src = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_src)


class InlineImages(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.src = self.tmp.name
        os.makedirs(os.path.join(self.src, 'figures', 'lamp'))
        Path(self.src, 'figures', 'lamp', '有.png').write_bytes(b'x')
        Path(self.src, 'figures', 'lamp', '甲 BUS SECT 2乙.png').write_bytes(b'x')

    def tearDown(self):
        self.tmp.cleanup()

    def test_missing_with_space_reported(self):
        body = '<tr><td>灯</td><td><img src="figures/lamp/丙 BUS SECT 2丁.png" w="20"></td></tr>'
        self.assertEqual(check_src.missing_inline_images(body, self.src), ['figures/lamp/丙 BUS SECT 2丁.png'])

    def test_present_files_pass(self):
        body = '<img src="figures/lamp/有.png" w="9"> <img class="x" src="figures/lamp/甲 BUS SECT 2乙.png">'
        self.assertEqual(check_src.missing_inline_images(body, self.src), [])

    def test_generated_names(self):
        import random
        rng = random.Random(5)
        alphabet = '甲乙丙丁ABC 12／（）_-'
        for _ in range(200):
            name = ''.join(rng.choice(alphabet) for _ in range(rng.randint(1, 12))).strip() or '甲'
            present = rng.random() < 0.5
            if present:
                Path(self.src, 'figures', 'lamp', name + '.png').write_bytes(b'x')
            body = '<td><img src="figures/lamp/%s.png" w="1"></td>' % name
            got = check_src.missing_inline_images(body, self.src)
            exists = os.path.exists(os.path.join(self.src, 'figures', 'lamp', name + '.png'))
            self.assertEqual(got, [] if exists else ['figures/lamp/%s.png' % name], name)


if __name__ == '__main__':
    unittest.main()
