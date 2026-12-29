"""在内存中用 YuNet 五点估算姿态，不计算身份特征。"""
import base64
import json
from pathlib import Path
import sys

import cv2
import numpy as np

MODEL = Path(__file__).parent / ".models/identity/face_detection_yunet_2023mar.onnx"


def landmarks(net, frame, edge):
    h, w = frame.shape[:2]
    scale = edge / max(w, h)
    width, height = round(w * scale), round(h * scale)
    resized = cv2.resize(frame, (width, height), interpolation=cv2.INTER_LINEAR)
    padded = cv2.copyMakeBorder(resized, 0, -height % 32, 0, -width % 32, cv2.BORDER_CONSTANT)
    # 直接解码 2023 版输出，兼容系统 OpenCV 4.6 的旧 FaceDetectorYN 接口。
    net.setInput(cv2.dnn.blobFromImage(padded))
    names = net.getUnconnectedOutLayersNames()
    out = dict(zip(names, net.forward(names)))
    boxes, scores, points = [], [], []
    for step in (8, 16, 32):
        cls = out[f'cls_{step}'].ravel().clip(0, 1)
        obj = out[f'obj_{step}'].ravel().clip(0, 1)
        confidence = np.sqrt(cls * obj)
        for index in np.flatnonzero(confidence >= .74):
            row, col = divmod(int(index), padded.shape[1] // step)
            origin = np.array([col, row])
            box = out[f'bbox_{step}'].reshape(-1, 4)[index]
            center = (origin + box[:2]) * step
            size = np.exp(box[2:]) * step
            boxes.append([*(center - size / 2), *size])
            scores.append(float(confidence[index]))
            points.append((out[f'kps_{step}'].reshape(-1, 5, 2)[index] + origin) * step)
    kept = np.asarray(cv2.dnn.NMSBoxes(boxes, scores, .74, .3)).ravel()
    if len(kept) > 1:
        if sum(scores[i] >= .82 for i in kept) > 1:
            raise ValueError("多人")
        return None
    if not len(kept):
        return None
    i = kept[0]
    pts = points[i]
    face_width = boxes[i][2]
    if (scores[i] < .82 or face_width < max(46, min(width, height) * .08)
            or (pts < 0).any() or (pts >= [width, height]).any()):
        return None
    eyes = pts[1] - pts[0]
    if not .22 * face_width < np.linalg.norm(eyes) < .72 * face_width or eyes[0] <= 0:
        return None
    nose = pts[2] - pts[:2].mean(axis=0)
    mouth = pts[3:].mean(axis=0) - pts[:2].mean(axis=0)
    down = np.array([-eyes[1], eyes[0]])
    if mouth @ down < .5 * (eyes @ eyes):
        return None
    # 以双眼连线为横轴消除歪头影响。转向和俯仰仅是相对量，侧倾为画面内角度。
    return [nose @ eyes / (eyes @ eyes), nose @ down / (mouth @ down),
            np.degrees(np.arctan2(eyes[1], eyes[0]))]


def measure(net, encoded):
    try:
        frame = cv2.imdecode(np.frombuffer(base64.b64decode(encoded, validate=True), np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            return None
        estimates = [p for edge in (640, 800, 960) if (p := landmarks(net, frame, edge)) is not None]
        if len(estimates) < 2:
            return None
        median = np.median(estimates, axis=0)
        if np.sum(np.all(np.abs(estimates - median) <= [.09, .10, 6], axis=1)) < 2:
            return None
        return dict(zip(("yaw", "pitch", "roll"), median.tolist()))
    except (ValueError, cv2.error, OverflowError):
        return None


if __name__ == "__main__":
    cv2.setNumThreads(1)
    detector = cv2.dnn.readNetFromONNX(np.frombuffer(MODEL.read_bytes(), np.uint8))
    json.dump([measure(detector, line.strip()) for line in sys.stdin.buffer], sys.stdout, allow_nan=False)
