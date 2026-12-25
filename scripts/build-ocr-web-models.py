"""网页版扫描识别的模型: 官方 PP-OCRv6 Small ONNX 的权重按半精度存放, 下载量减半。

用法: python3 scripts/build-ocr-web-models.py <det.onnx> <rec.onnx> <输出目录>   (pip install onnx numpy)
来源 (Apache-2.0): huggingface.co/PaddlePaddle/PP-OCRv6_small_{det,rec}_onnx, 校验值见下。
每个大权重换成 float16 加一个 Cast, 推理仍是 float32 (onnxruntime 载入时展开); 与各端原生模型的存放精度一致。
"""
import hashlib, pathlib, sys
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SOURCES = {
    "det": "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
    "rec": "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
}


def halve(model):
    graph = model.graph
    casts = []
    for tensor in graph.initializer:
        if tensor.data_type != TensorProto.FLOAT:
            continue
        values = numpy_helper.to_array(tensor)
        if values.size < 256 or np.abs(values).max() > 65000:
            continue
        name = tensor.name
        tensor.CopyFrom(numpy_helper.from_array(values.astype(np.float16), name + "_f16"))
        casts.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT))
    # 有些导出把权重写成 Constant 节点
    nodes = []
    for node in graph.node:
        value = next((a for a in node.attribute if a.name == "value"), None)
        if node.op_type == "Constant" and value is not None and value.t.data_type == TensorProto.FLOAT:
            values = numpy_helper.to_array(value.t)
            if values.size >= 256 and np.abs(values).max() <= 65000:
                name = node.output[0]
                graph.initializer.append(numpy_helper.from_array(values.astype(np.float16), name + "_f16"))
                nodes.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT))
                continue
        nodes.append(node)
    del graph.node[:]
    graph.node.extend(casts + nodes)
    onnx.checker.check_model(model)
    return model


out = pathlib.Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
for kind, source in zip(("det", "rec"), sys.argv[1:3]):
    data = pathlib.Path(source).read_bytes()
    assert hashlib.sha256(data).hexdigest() == SOURCES[kind], f"{source}: 校验值不符"
    target = halve(onnx.load_from_string(data)).SerializeToString()
    path = out / f"PP-OCRv6_small_{kind}_f16.onnx"
    path.write_bytes(target)
    print(path, len(target), hashlib.sha256(target).hexdigest())
