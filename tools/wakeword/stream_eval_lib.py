import os
W = os.environ.get('WW', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work'))  # scratch dir
J = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')  # repo root
import numpy as np
from openwakeword.model import Model
M = J + '/public/models/openwakeword/'
def run(model_path, stream):
    m = Model(wakeword_models=[model_path], inference_framework='onnx', melspec_model_path=M+'melspectrogram.onnx', embedding_model_path=M+'embedding_model.onnx')
    key = list(m.models.keys())[0]; scores = []
    for i in range(0, len(stream) - 1280, 1280): scores.append(m.predict(stream[i:i+1280])[key])
    return np.array(scores)
