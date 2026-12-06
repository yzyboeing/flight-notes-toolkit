"""T42（12-05 深夜；原 T40 撞号改号）：判断表不得出现「信号灯」行。
回归：12-05 第一轮只删了检查单图已画灯的 84 行，留下 11 行，全书有的有有的没有；生成脚本也还会写回这一行。只用合成数据。"""
import importlib.util
import random
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('check_src', ROOT / 'tools/check_src.py')
check_src = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_src)


class LampRows(unittest.TestCase):
    def test_row_found(self):
        body = '<table>\n<tr><td><strong>信号灯</strong></td><td><img src="figures/lamp/甲.png" w="28"></td></tr>\n</table>'
        self.assertEqual(check_src.lamp_rows(body), 1)

    def test_text_row_found(self):
        self.assertEqual(check_src.lamp_rows('<tr><td><strong>信号灯</strong></td><td>甲灯亮。</td></tr>'), 1)

    def test_lamp_in_status_cell_ok(self):
        body = '<tr><td><strong>QRH 状况</strong></td><td><img src="figures/lamp/甲.png" w="28"><br>乙。</td></tr>'
        self.assertEqual(check_src.lamp_rows(body), 0)

    def test_word_in_text_ok(self):
        self.assertEqual(check_src.lamp_rows('<tr><td>①</td><td>信号灯亮时检查。</td></tr>'), 0)

    def test_generated(self):
        rng = random.Random(7)
        for _ in range(300):
            k = rng.randint(0, 4)
            rows = []
            for _ in range(k):
                sp = rng.choice(['', ' ', '\n'])
                strong = rng.random() < 0.7
                rows.append('<tr>%s<td>%s信号灯%s</td><td>x</td></tr>' % (sp, '<strong>' if strong else '', '</strong>' if strong else ''))
            others = ['<tr><td><strong>QRH 状况</strong></td><td>信号灯 y</td></tr>'] * rng.randint(0, 3)
            allr = rows + others
            rng.shuffle(allr)
            self.assertEqual(check_src.lamp_rows('\n'.join(allr)), k)


if __name__ == '__main__':
    unittest.main()
